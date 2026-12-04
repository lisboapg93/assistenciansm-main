-- Nome digitado sem título ("Fulano") não casava com o membro "M. Fulano"
-- (Quadro de Mestre): a sessão gravava "Fulano" e ensure_person_members
-- criava um membro duplicado sem grau. Agora um nome sem título resolve para o
-- único membro de Quadro de Mestre ou Corpo do Conselho com o mesmo nome base.
-- Havendo membro exato sem título, ou mais de um candidato, nada muda.
-- Mesma regra de findMemberByName (src/lib/memberDisplay.ts).

CREATE OR REPLACE FUNCTION public.find_member_display_name(p_name text)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_key text := public.member_identity_key(p_name, NULL);
  v_display text;
  v_count integer;
BEGIN
  IF v_key IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT public.member_display_name(name, grau) INTO v_display
  FROM public.members
  WHERE public.member_identity_key(name, grau) = v_key
  LIMIT 1;

  IF v_display IS NOT NULL OR v_key ~ '^[mc]\. ' THEN
    RETURN v_display;
  END IF;

  SELECT count(*), min(public.member_display_name(name, grau))
  INTO v_count, v_display
  FROM public.members
  WHERE grau IN ('Quadro de Mestre', 'Corpo do Conselho')
    AND regexp_replace(public.member_identity_key(name, grau), '^[mc]\. ', '') = v_key;

  RETURN CASE WHEN v_count = 1 THEN v_display END;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.find_member_display_name(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_member_display_name(text) TO authenticated, service_role;

-- Só resolve campos novos ou alterados: nomes históricos não editados ficam
-- como estão (e não disparam revalidação de funções em validate_session_data).
CREATE OR REPLACE FUNCTION public.normalize_session_person_names()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_is_insert boolean := TG_OP = 'INSERT';
BEGIN
  IF v_is_insert OR NEW.dirigente IS DISTINCT FROM OLD.dirigente THEN
    NEW.dirigente := COALESCE(public.find_member_display_name(NEW.dirigente),
      public.normalize_person_name(NEW.dirigente));
  END IF;
  IF v_is_insert OR NEW.explanador IS DISTINCT FROM OLD.explanador THEN
    NEW.explanador := COALESCE(public.find_member_display_name(NEW.explanador),
      public.normalize_person_name(NEW.explanador));
  END IF;
  IF v_is_insert OR NEW.leitor IS DISTINCT FROM OLD.leitor THEN
    NEW.leitor := COALESCE(public.find_member_display_name(NEW.leitor),
      public.normalize_person_name(NEW.leitor));
  END IF;
  IF v_is_insert OR NEW.mestre_assistente IS DISTINCT FROM OLD.mestre_assistente THEN
    NEW.mestre_assistente := COALESCE(public.find_member_display_name(NEW.mestre_assistente),
      public.normalize_person_name(NEW.mestre_assistente));
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.ensure_person_members(p_names text[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_name text;
BEGIN
  FOR v_name IN
    SELECT DISTINCT public.normalize_person_name(name)
    FROM unnest(p_names) AS names(name)
    WHERE public.normalize_person_name(name) IS NOT NULL
  LOOP
    IF public.find_member_display_name(v_name) IS NOT NULL THEN
      CONTINUE;
    END IF;

    BEGIN
      INSERT INTO public.members (name) VALUES (v_name);
    EXCEPTION WHEN unique_violation THEN
      NULL;
    END;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.ensure_person_members(text[]) FROM PUBLIC, anon, authenticated;

-- O nome do lote "Saldo YYYY-MM-DD - tipo" também leva o tipo da sessão:
-- mudar só o tipo deixava o nome antigo (e a troca de data seguinte não o
-- reconhecia mais como nome gerado).
DROP TRIGGER IF EXISTS sync_session_movement_dates_after_update ON public.session;
CREATE TRIGGER sync_session_movement_dates_after_update
  AFTER UPDATE OF date, type ON public.session
  FOR EACH ROW
  WHEN (OLD.date IS DISTINCT FROM NEW.date OR OLD.type IS DISTINCT FROM NEW.type)
  EXECUTE FUNCTION public.sync_session_movement_dates();

NOTIFY pgrst, 'reload schema';
