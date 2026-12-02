-- 1. Ao excluir uma sessão, o trigger reverse_session_consumption grava o
--    estorno e a FK (ON DELETE SET NULL) zera session_id do consumo original e
--    do estorno. Os relatórios passavam a contar o consumo como "legado" e o
--    estorno como entrada. A coluna session_deleted marca o par para que os
--    relatórios o ignorem (o saldo do lote não muda: um anula o outro).
-- 2. Mudar a data da sessão atualizava só as movimentações; o lote "Saldo"
--    de sessão unida mantinha nome e data de envase antigos.

ALTER TABLE public.stock_movement
  ADD COLUMN IF NOT EXISTS session_deleted boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.reverse_session_consumption()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_movement record;
BEGIN
  PERFORM vegetal.id
  FROM public.vegetal AS vegetal
  WHERE EXISTS (
    SELECT 1 FROM public.stock_movement AS movement
    WHERE movement.session_id = OLD.id
      AND movement.type IN ('Consumo', 'Saldo')
      AND movement.vegetal_id = vegetal.id
  )
  ORDER BY vegetal.id
  FOR UPDATE OF vegetal;

  -- Valida todos os saldos antes de qualquer estorno. Os locks acima duram
  -- até o fim da exclusão e impedem que uma sessão consuma o saldo no intervalo.
  FOR v_movement IN
    SELECT movement.vegetal_id, sum(movement.quantity) AS quantity,
      vegetal.quantity AS current_quantity
    FROM public.stock_movement AS movement
    JOIN public.vegetal AS vegetal ON vegetal.id = movement.vegetal_id
    WHERE movement.session_id = OLD.id AND movement.type = 'Saldo'
    GROUP BY movement.vegetal_id, vegetal.quantity
  LOOP
    IF v_movement.current_quantity < v_movement.quantity THEN
      RAISE EXCEPTION 'Não é possível excluir: o saldo do vegetal unido já foi parcialmente consumido em outra sessão';
    END IF;
  END LOOP;

  FOR v_movement IN
    SELECT vegetal_id, sum(quantity) AS quantity
    FROM public.stock_movement
    WHERE session_id = OLD.id AND type = 'Consumo' AND vegetal_id IS NOT NULL
    GROUP BY vegetal_id
    ORDER BY vegetal_id
  LOOP
    UPDATE public.vegetal
    SET quantity = quantity + v_movement.quantity
    WHERE id = v_movement.vegetal_id;

    IF FOUND THEN
      INSERT INTO public.stock_movement (type, quantity, vegetal_id, session_id, details)
      VALUES ('Ajuste', -v_movement.quantity, v_movement.vegetal_id, OLD.id, 'Estorno por exclusão de sessão');
    END IF;
  END LOOP;

  FOR v_movement IN
    SELECT vegetal_id, quantity
    FROM public.stock_movement
    WHERE session_id = OLD.id AND type = 'Saldo' AND vegetal_id IS NOT NULL
    ORDER BY vegetal_id, id
  LOOP
    UPDATE public.vegetal
    SET quantity = quantity - v_movement.quantity
    WHERE id = v_movement.vegetal_id;

    IF FOUND THEN
      INSERT INTO public.stock_movement (type, quantity, vegetal_id, session_id, details)
      VALUES ('Ajuste', v_movement.quantity, v_movement.vegetal_id, OLD.id, 'Estorno de saldo por exclusão de sessão');
    END IF;
  END LOOP;

  -- Marca antes que a FK zere session_id.
  UPDATE public.stock_movement
  SET session_deleted = true
  WHERE session_id = OLD.id AND NOT session_deleted;

  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION public.reverse_session_consumption() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.sync_session_movement_dates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.stock_movement
  SET date = NEW.date
  WHERE session_id = NEW.id
    AND type IN ('Consumo', 'Saldo')
    AND date IS DISTINCT FROM NEW.date;

  -- Lote criado pela sessão unida: nome e envase seguem a data da sessão
  -- (mesmo formato de register_session_with_consumption). Só renomeia se o
  -- nome ainda é o gerado automaticamente.
  UPDATE public.vegetal AS vegetal
  SET envase_date = (NEW.date AT TIME ZONE 'UTC')::date,
    name = CASE
      WHEN vegetal.name = 'Saldo ' || to_char((OLD.date AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') || ' - ' || OLD.type
        THEN 'Saldo ' || to_char((NEW.date AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') || ' - ' || NEW.type
      ELSE vegetal.name
    END
  FROM public.stock_movement AS movement
  WHERE movement.session_id = NEW.id
    AND movement.type = 'Saldo'
    AND movement.vegetal_id = vegetal.id
    AND vegetal.master = 'União';

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.sync_session_movement_dates() FROM PUBLIC, anon, authenticated;

-- Histórico: marca estornos já gravados e o consumo/saldo que cada um anulou
-- (mesmo lote, quantidade espelhada, sem sessão, gravado antes do estorno).
DO $$
DECLARE
  v_reversal record;
  v_original_id uuid;
BEGIN
  FOR v_reversal IN
    SELECT id, vegetal_id, quantity, details, created_at
    FROM public.stock_movement
    WHERE type = 'Ajuste'
      AND session_id IS NULL
      AND NOT session_deleted
      AND details IN ('Estorno por exclusão de sessão', 'Estorno de saldo por exclusão de sessão')
    ORDER BY created_at, id
  LOOP
    SELECT original.id INTO v_original_id
    FROM public.stock_movement AS original
    WHERE original.session_id IS NULL
      AND NOT original.session_deleted
      AND original.vegetal_id IS NOT DISTINCT FROM v_reversal.vegetal_id
      AND original.created_at <= v_reversal.created_at
      AND (
        (v_reversal.details = 'Estorno por exclusão de sessão'
          AND original.type = 'Consumo' AND original.quantity = -v_reversal.quantity)
        OR (v_reversal.details = 'Estorno de saldo por exclusão de sessão'
          AND original.type = 'Saldo' AND original.quantity = v_reversal.quantity)
      )
    ORDER BY original.created_at DESC, original.id DESC
    LIMIT 1;

    IF v_original_id IS NOT NULL THEN
      UPDATE public.stock_movement
      SET session_deleted = true
      WHERE id IN (v_original_id, v_reversal.id);
    END IF;
  END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';
