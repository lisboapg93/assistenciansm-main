-- A UI compara nomes com \s e trim() do JavaScript, que também tratam como
-- espaço U+1680, U+2000–U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 e
-- U+FEFF. normalize_person_name só reconhecia tab/LF/VT/FF/CR/espaço/NBSP:
-- "João<U+202F>Silva" e "João Silva" eram a mesma pessoa no cliente e
-- identidades diferentes no banco.
--
-- Mesmo padrão de 20261107130000: bloco único (atômico mesmo sem transação
-- externa) que troca a função IMMUTABLE, aborta em colisão sem apagar
-- cadastros e recria o índice de identidade com as novas chaves.
DO $migration$
DECLARE
  -- Mesmo conjunto de \s do JavaScript (ECMAScript WhiteSpace + LineTerminator).
  c_extra_spaces constant text := U&'[\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]';
  v_collision_count bigint;
  v_example_ids text;
BEGIN
  -- Impede alterações de membros entre a verificação e a criação do índice.
  LOCK TABLE public.members IN ACCESS EXCLUSIVE MODE;
  LOCK TABLE public.session IN ACCESS EXCLUSIVE MODE;

  -- Não consulte o índice com as chaves antigas após trocar a função.
  DROP INDEX public.members_identity_key_unique_idx;

  EXECUTE $definition$
    CREATE OR REPLACE FUNCTION public.normalize_person_name(p_name text)
    RETURNS text
    LANGUAGE sql
    IMMUTABLE
    SET search_path = ''
    AS $function$
      SELECT NULLIF(array_to_string(ARRAY(
        SELECT upper(translate(left(part, 1),
          'áàâãäéèêëíìîïóòôõöúùûüçñ',
          'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ'
        )) || lower(translate(substr(part, 2),
          'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ',
          'áàâãäéèêëíìîïóòôõöúùûüçñ'
        ))
        FROM unnest(regexp_split_to_array(
          btrim(regexp_replace(
            translate(normalize(p_name, NFC),
              'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ',
              'áàâãäéèêëíìîïóòôõöúùûüçñ'
            ),
            U&'[\0009\000A\000B\000C\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+',
            ' ',
            'g'
          )),
          ' '
        )) AS parts(part)
      ), ' '), '');
    $function$;
  $definition$;

  -- person_name_key, member_display_name e member_identity_key derivam de
  -- normalize_person_name e passam a usar o novo conjunto sem redefinição.

  SELECT count(*), min(collision.ids)
  INTO v_collision_count, v_example_ids
  FROM (
    SELECT string_agg(id::text, ', ' ORDER BY created_at, id) AS ids
    FROM public.members
    WHERE public.member_identity_key(name, grau) IS NOT NULL
    GROUP BY public.member_identity_key(name, grau)
    HAVING count(*) > 1
  ) AS collision;

  IF v_collision_count > 0 THEN
    -- Grau e vínculo ao núcleo podem divergir: não há escolha automática
    -- segura. Abortar preserva cadastros, histórico, função e índice.
    RAISE EXCEPTION 'Normalização de espaços Unicode encontrou % grupo(s) de membros duplicados', v_collision_count
      USING ERRCODE = 'unique_violation',
        CONSTRAINT = 'members_identity_key_unique_idx',
        DETAIL = 'IDs de um grupo conflitante: ' || v_example_ids,
        HINT = 'Revise os cadastros conflitantes preservando grau, vínculo ao núcleo e histórico; depois reaplique a migration.';
  END IF;

  -- Reescreve somente nomes que contêm os espaços recém-reconhecidos; os
  -- demais já estão como a função os deixaria. Os triggers de usuário ficam
  -- desligados nesta transação: a mudança é só de espaços, não deve gerar
  -- auditoria, alterar updated_at nem revalidar sessões legadas.
  ALTER TABLE public.members DISABLE TRIGGER USER;
  UPDATE public.members
  SET name = public.normalize_person_name(name)
  WHERE name ~ c_extra_spaces
    AND public.normalize_person_name(name) IS NOT NULL;
  ALTER TABLE public.members ENABLE TRIGGER USER;

  ALTER TABLE public.session DISABLE TRIGGER USER;
  UPDATE public.session
  SET
    dirigente = CASE WHEN dirigente ~ c_extra_spaces
      THEN COALESCE(public.normalize_person_name(dirigente), dirigente) ELSE dirigente END,
    explanador = CASE WHEN explanador ~ c_extra_spaces
      THEN public.normalize_person_name(explanador) ELSE explanador END,
    leitor = CASE WHEN leitor ~ c_extra_spaces
      THEN public.normalize_person_name(leitor) ELSE leitor END,
    mestre_assistente = CASE WHEN mestre_assistente ~ c_extra_spaces
      THEN public.normalize_person_name(mestre_assistente) ELSE mestre_assistente END,
    registered_by_name = CASE WHEN registered_by_name ~ c_extra_spaces
      THEN COALESCE(public.normalize_person_name(registered_by_name), registered_by_name)
      ELSE registered_by_name END
  WHERE dirigente ~ c_extra_spaces
    OR explanador ~ c_extra_spaces
    OR leitor ~ c_extra_spaces
    OR mestre_assistente ~ c_extra_spaces
    OR registered_by_name ~ c_extra_spaces;
  ALTER TABLE public.session ENABLE TRIGGER USER;

  -- member_identity_key preserva M./C. como parte da identidade.
  CREATE UNIQUE INDEX members_identity_key_unique_idx
    ON public.members (public.member_identity_key(name, grau));
END;
$migration$;

NOTIFY pgrst, 'reload schema';
