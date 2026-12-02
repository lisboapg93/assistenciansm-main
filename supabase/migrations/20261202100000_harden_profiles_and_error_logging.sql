-- Endurece perfis, gravação de logs de erro e privilégios de funções.
--
-- 1. profiles.display_name vira audit_logs.actor_name (audit_data_change).
--    A política "Users can update own profile" deixava cada usuário renomear o
--    próprio perfil e assinar auditorias com outro nome. O app não altera
--    perfis; a escrita passa a ser exclusiva do gatilho handle_new_user e do
--    service_role.
-- 2. log_auth_error é a única função aberta a anon. Os textos explicativos
--    (error_summary, error_cause...) têm prioridade sobre o texto calculado em
--    /erros, então um anônimo podia gravar instruções falsas para editores.
--    Para quem não tem papel, esses campos são descartados; os limites caem
--    para 200 caracteres e autenticados ganham limite por usuário.
-- 3. log_application_error e log_operation_failure exigem papel e limite por
--    usuário. Excesso ou falta de papel descarta o log em silêncio (NULL),
--    como log_auth_error, para não quebrar o fluxo do cliente.
-- 4. No Supabase, funções em public recebem EXECUTE explícito para anon por
--    privilégio padrão, então REVOKE ... FROM PUBLIC não bloqueia anon.
--    Revoga anon de todas as funções chamáveis, exceto log_auth_error.
--    authenticated mantém EXECUTE em has_role/is_authenticated: políticas RLS
--    são avaliadas com o papel de quem consulta.

-- 1. Perfis ------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.profiles FROM anon, authenticated;

-- Índices para os limites por usuário.
CREATE INDEX IF NOT EXISTS error_logs_user_occurred_at_idx
  ON public.error_logs (user_id, occurred_at DESC)
  WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS operation_failure_logs_user_occurred_at_idx
  ON public.operation_failure_logs (user_id, occurred_at DESC)
  WHERE user_id IS NOT NULL;

-- 2. log_auth_error ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.log_auth_error(
  p_error_message text,
  p_error_location text,
  p_category text,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  -- Limite global (todas as origens anônimas) de registros por minuto.
  c_max_anonymous_per_minute constant integer := 30;
  -- Limite por usuário autenticado.
  c_max_user_per_minute constant integer := 10;
  c_max_length constant integer := 200;
  c_allowed_keys constant text[] := ARRAY[
    'category', 'error_code', 'original_message', 'error_details', 'error_hint',
    'error_category', 'error_summary', 'error_cause', 'error_recommended_action',
    'error_location_label'
  ];
  -- Textos que a tela /erros exibe no lugar da explicação calculada. Só são
  -- aceitos de quem tem papel no sistema.
  c_explanation_keys constant text[] := ARRAY[
    'error_category', 'error_summary', 'error_cause', 'error_recommended_action',
    'error_location_label'
  ];
  -- E-mails e JWTs nunca devem ser persistidos, mesmo que o cliente falhe ao
  -- sanitizar a mensagem.
  c_email_pattern constant text := '[[:alnum:]._%+-]+@[[:alnum:].-]+\.[[:alpha:]]{2,}';
  c_jwt_pattern constant text := 'eyJ[[:alnum:]_-]*\.[[:alnum:]_-]+(\.[[:alnum:]_-]+)?';
  v_user_id uuid := auth.uid();
  v_trusted boolean := false;
  v_message text;
  v_metadata jsonb := '{}'::jsonb;
  v_key text;
  v_value jsonb;
  v_recent integer;
  v_log_id uuid;
BEGIN
  IF COALESCE(btrim(p_error_message), '') = '' THEN
    RAISE EXCEPTION 'Mensagem do erro é obrigatória' USING ERRCODE = '22023';
  END IF;

  -- Só a tela de login usa esta função.
  IF p_error_location IS NULL OR p_error_location !~ '^Login\.[A-Za-z]{1,60}$' THEN
    RAISE EXCEPTION 'Local de erro de autenticação inválido' USING ERRCODE = '22023';
  END IF;

  -- Credenciais inválidas e e-mail não confirmado são esperados e não são
  -- registrados; apenas falhas operacionais do login entram aqui.
  IF p_category IS NULL OR p_category NOT IN (
    'offline', 'supabase_connection', 'supabase_server', 'rate_limited', 'unknown'
  ) THEN
    RAISE EXCEPTION 'Categoria de erro de autenticação inválida' USING ERRCODE = '22023';
  END IF;

  IF v_user_id IS NULL THEN
    -- Serializa o limite: sem o lock, chamadas simultâneas poderiam contar o
    -- mesmo total e ultrapassá-lo.
    PERFORM pg_advisory_xact_lock(hashtext('public.log_auth_error'));

    SELECT count(*)
    INTO v_recent
    FROM public.error_logs
    WHERE user_id IS NULL
      AND operation = 'auth'
      AND occurred_at > clock_timestamp() - interval '1 minute';

    IF v_recent >= c_max_anonymous_per_minute THEN
      -- Descarta silenciosamente: o login não deve falhar por causa do log.
      RETURN NULL;
    END IF;
  ELSE
    PERFORM pg_advisory_xact_lock(hashtext('public.error_logs:' || v_user_id::text));

    SELECT count(*)
    INTO v_recent
    FROM public.error_logs
    WHERE user_id = v_user_id
      AND operation = 'auth'
      AND occurred_at > clock_timestamp() - interval '1 minute';

    IF v_recent >= c_max_user_per_minute THEN
      RETURN NULL;
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.user_roles WHERE user_id = v_user_id
    ) INTO v_trusted;
  END IF;

  v_message := regexp_replace(
    regexp_replace(left(p_error_message, c_max_length), c_email_pattern, '[e-mail oculto]', 'g'),
    c_jwt_pattern, '[token oculto]', 'g'
  );

  IF jsonb_typeof(p_metadata) = 'object' THEN
    FOR v_key, v_value IN SELECT key, value FROM jsonb_each(p_metadata) LOOP
      IF v_key = ANY (c_allowed_keys)
        AND jsonb_typeof(v_value) = 'string'
        AND (v_trusted OR NOT v_key = ANY (c_explanation_keys)) THEN
        v_metadata := v_metadata || jsonb_build_object(v_key, regexp_replace(
          regexp_replace(left(v_value #>> '{}', c_max_length), c_email_pattern, '[e-mail oculto]', 'g'),
          c_jwt_pattern, '[token oculto]', 'g'
        ));
      END IF;
    END LOOP;
  END IF;

  v_metadata := v_metadata || jsonb_build_object(
    'category', p_category,
    'anonymous', v_user_id IS NULL
  );

  INSERT INTO public.error_logs (
    error_message,
    error_location,
    operation,
    entity,
    entity_id,
    metadata,
    user_id
  )
  VALUES (
    v_message,
    p_error_location,
    'auth',
    'authentication',
    NULL,
    v_metadata,
    v_user_id
  )
  RETURNING id INTO v_log_id;

  RETURN v_log_id;
END;
$$;

COMMENT ON FUNCTION public.log_auth_error(text, text, text, jsonb) IS
  'Registra falhas operacionais do login, inclusive sem sessão, com escopo, tamanho e volume limitados.';

REVOKE ALL ON FUNCTION public.log_auth_error(text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.log_auth_error(text, text, text, jsonb) TO anon, authenticated;

-- 3. log_application_error ---------------------------------------------------
CREATE OR REPLACE FUNCTION public.log_application_error(
  p_error_message text,
  p_error_location text,
  p_operation text DEFAULT NULL,
  p_entity text DEFAULT NULL,
  p_entity_id text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_max_per_minute constant integer := 60;
  v_user_id uuid := auth.uid();
  v_recent integer;
  v_log_id uuid;
  v_metadata jsonb;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária para registrar um erro'
      USING ERRCODE = '42501';
  END IF;

  IF COALESCE(btrim(p_error_message), '') = ''
    OR COALESCE(btrim(p_error_location), '') = '' THEN
    RAISE EXCEPTION 'Mensagem e local do erro são obrigatórios'
      USING ERRCODE = '22023';
  END IF;

  -- Conta sem papel não usa o sistema; descarta sem quebrar o cliente.
  IF NOT (
    public.has_role(v_user_id, 'viewer'::public.app_role)
    OR public.has_role(v_user_id, 'editor'::public.app_role)
    OR public.has_role(v_user_id, 'assistant'::public.app_role)
  ) THEN
    RETURN NULL;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('public.error_logs:' || v_user_id::text));

  SELECT count(*)
  INTO v_recent
  FROM public.error_logs
  WHERE user_id = v_user_id
    AND occurred_at > clock_timestamp() - interval '1 minute';

  IF v_recent >= c_max_per_minute THEN
    RETURN NULL;
  END IF;

  v_metadata := CASE
    WHEN jsonb_typeof(COALESCE(p_metadata, '{}'::jsonb)) = 'object'
      THEN COALESCE(p_metadata, '{}'::jsonb)
    ELSE '{}'::jsonb
  END;

  IF octet_length(v_metadata::text) > 8192 THEN
    v_metadata := jsonb_build_object('metadata_truncated', true);
  END IF;

  INSERT INTO public.error_logs (
    error_message,
    error_location,
    operation,
    entity,
    entity_id,
    metadata,
    user_id
  )
  VALUES (
    left(p_error_message, 4000),
    left(p_error_location, 200),
    left(p_operation, 30),
    left(p_entity, 100),
    left(p_entity_id, 200),
    v_metadata,
    v_user_id
  )
  RETURNING id INTO v_log_id;

  RETURN v_log_id;
END;
$$;

REVOKE ALL ON FUNCTION public.log_application_error(text, text, text, text, text, jsonb)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_application_error(text, text, text, text, text, jsonb)
  TO authenticated;

-- 3. log_operation_failure ---------------------------------------------------
CREATE OR REPLACE FUNCTION public.log_operation_failure(
  p_error_message text,
  p_error_location text,
  p_operation text,
  p_entity text,
  p_entity_id text DEFAULT NULL,
  p_error_code text DEFAULT NULL,
  p_input_payload jsonb DEFAULT '{}'::jsonb,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_max_per_minute constant integer := 60;
  v_user_id uuid := auth.uid();
  v_recent integer;
  v_log_id uuid;
  v_input_payload jsonb;
  v_metadata jsonb;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária para registrar uma falha operacional'
      USING ERRCODE = '42501';
  END IF;

  IF p_operation IS NULL
    OR p_operation NOT IN ('create', 'update', 'delete', 'import')
    OR COALESCE(btrim(p_error_message), '') = ''
    OR COALESCE(btrim(p_error_location), '') = ''
    OR COALESCE(btrim(p_entity), '') = '' THEN
    RAISE EXCEPTION 'Dados inválidos para registrar falha operacional'
      USING ERRCODE = '22023';
  END IF;

  IF NOT (
    public.has_role(v_user_id, 'viewer'::public.app_role)
    OR public.has_role(v_user_id, 'editor'::public.app_role)
    OR public.has_role(v_user_id, 'assistant'::public.app_role)
  ) THEN
    RETURN NULL;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('public.operation_failure_logs:' || v_user_id::text));

  SELECT count(*)
  INTO v_recent
  FROM public.operation_failure_logs
  WHERE user_id = v_user_id
    AND occurred_at > clock_timestamp() - interval '1 minute';

  IF v_recent >= c_max_per_minute THEN
    RETURN NULL;
  END IF;

  v_input_payload := CASE
    WHEN jsonb_typeof(COALESCE(p_input_payload, '{}'::jsonb)) = 'object'
      THEN COALESCE(p_input_payload, '{}'::jsonb)
    ELSE '{}'::jsonb
  END;
  v_metadata := CASE
    WHEN jsonb_typeof(COALESCE(p_metadata, '{}'::jsonb)) = 'object'
      THEN COALESCE(p_metadata, '{}'::jsonb)
    ELSE '{}'::jsonb
  END;

  IF octet_length(v_input_payload::text) > 16384 THEN
    v_input_payload := jsonb_build_object('payload_truncated', true);
  END IF;
  IF octet_length(v_metadata::text) > 8192 THEN
    v_metadata := jsonb_build_object('metadata_truncated', true);
  END IF;

  INSERT INTO public.operation_failure_logs (
    operation,
    entity,
    entity_id,
    error_message,
    error_code,
    error_location,
    input_payload,
    metadata,
    user_id
  ) VALUES (
    p_operation,
    left(p_entity, 100),
    left(p_entity_id, 200),
    left(p_error_message, 4000),
    left(p_error_code, 100),
    left(p_error_location, 200),
    v_input_payload,
    v_metadata,
    v_user_id
  ) RETURNING id INTO v_log_id;

  RETURN v_log_id;
END;
$$;

REVOKE ALL ON FUNCTION public.log_operation_failure(text, text, text, text, text, text, jsonb, jsonb)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_operation_failure(text, text, text, text, text, text, jsonb, jsonb)
  TO authenticated;

-- 4. Funções fora do alcance de anon -----------------------------------------
-- Funções de gatilho ficam de fora: não podem ser chamadas diretamente.
-- Funções que ainda tinham EXECUTE para PUBLIC (anon herdaria por ele):
-- revoga PUBLIC/anon e concede explicitamente a quem já usava.
REVOKE EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.is_authenticated() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_authenticated() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.member_identity_key(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.member_identity_key(text, text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.member_display_name(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.member_display_name(text, text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.normalize_person_name(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.normalize_person_name(text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.person_name_key(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.person_name_key(text) TO authenticated, service_role;

-- Demais funções chamáveis: só remove anon (PUBLIC já havia sido revogado).

REVOKE EXECUTE ON FUNCTION public.create_vegetal_with_movement(jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.change_vegetal_stock(uuid, text, numeric, numeric, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_stock_forecast() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.list_operation_failure_logs(integer) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.list_audit_logs(
  integer, integer, text, text, text, timestamp with time zone, timestamp with time zone
) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.register_session_with_consumption(jsonb, jsonb, jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.update_session_metadata(uuid, jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.ensure_person_members(text[]) FROM PUBLIC, anon;

NOTIFY pgrst, 'reload schema';
