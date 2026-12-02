-- Falhas de login acontecem sem sessão, mas log_application_error exige
-- auth.uid(). Esta função é a única porta de escrita aberta a anon: grava
-- apenas entradas de autenticação, com campos limitados, sem dados pessoais
-- óbvios e com limite global por minuto para impedir spam na tabela.

-- Consulta do limite por minuto sem varrer os demais registros.
CREATE INDEX IF NOT EXISTS error_logs_anonymous_auth_occurred_at_idx
  ON public.error_logs (occurred_at DESC)
  WHERE user_id IS NULL AND operation = 'auth';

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
  c_max_per_minute constant integer := 30;
  c_allowed_keys constant text[] := ARRAY[
    'category', 'error_code', 'original_message', 'error_details', 'error_hint',
    'error_category', 'error_summary', 'error_cause', 'error_recommended_action',
    'error_location_label'
  ];
  -- E-mails e JWTs nunca devem ser persistidos, mesmo que o cliente falhe ao
  -- sanitizar a mensagem.
  c_email_pattern constant text := '[[:alnum:]._%+-]+@[[:alnum:].-]+\.[[:alpha:]]{2,}';
  c_jwt_pattern constant text := 'eyJ[[:alnum:]_-]*\.[[:alnum:]_-]+(\.[[:alnum:]_-]+)?';
  v_user_id uuid := auth.uid();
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

  -- O limite vale para chamadas anônimas; usuários autenticados ficam
  -- identificados no registro.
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

    IF v_recent >= c_max_per_minute THEN
      -- Descarta silenciosamente: o login não deve falhar por causa do log.
      RETURN NULL;
    END IF;
  END IF;

  v_message := regexp_replace(
    regexp_replace(left(p_error_message, 500), c_email_pattern, '[e-mail oculto]', 'g'),
    c_jwt_pattern, '[token oculto]', 'g'
  );

  IF jsonb_typeof(p_metadata) = 'object' THEN
    FOR v_key, v_value IN SELECT key, value FROM jsonb_each(p_metadata) LOOP
      IF v_key = ANY (c_allowed_keys) AND jsonb_typeof(v_value) = 'string' THEN
        v_metadata := v_metadata || jsonb_build_object(v_key, regexp_replace(
          regexp_replace(left(v_value #>> '{}', 500), c_email_pattern, '[e-mail oculto]', 'g'),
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
  'Registra falhas operacionais do login, inclusive sem sessão, com escopo e volume limitados.';

REVOKE ALL ON FUNCTION public.log_auth_error(text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.log_auth_error(text, text, text, jsonb) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
