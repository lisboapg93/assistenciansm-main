-- Contas autenticadas sem papel (ex.: criadas por signUp direto na API) não
-- devem ler membros, lotes nem movimentações de estoque. Os três papéis do
-- app usam essas tabelas (assistente cadastra sessões e consulta o estoque).

DROP POLICY IF EXISTS "Authenticated users can read members" ON public.members;
CREATE POLICY "Viewers, editors and assistants can read members"
  ON public.members FOR SELECT TO authenticated
  USING (
    public.has_role(auth.uid(), 'viewer'::public.app_role)
    OR public.has_role(auth.uid(), 'editor'::public.app_role)
    OR public.has_role(auth.uid(), 'assistant'::public.app_role)
  );

DROP POLICY IF EXISTS "Authenticated users can read vegetal" ON public.vegetal;
CREATE POLICY "Viewers, editors and assistants can read vegetal"
  ON public.vegetal FOR SELECT TO authenticated
  USING (
    public.has_role(auth.uid(), 'viewer'::public.app_role)
    OR public.has_role(auth.uid(), 'editor'::public.app_role)
    OR public.has_role(auth.uid(), 'assistant'::public.app_role)
  );

DROP POLICY IF EXISTS "Authenticated users can read stock_movement" ON public.stock_movement;
CREATE POLICY "Viewers, editors and assistants can read stock_movement"
  ON public.stock_movement FOR SELECT TO authenticated
  USING (
    public.has_role(auth.uid(), 'viewer'::public.app_role)
    OR public.has_role(auth.uid(), 'editor'::public.app_role)
    OR public.has_role(auth.uid(), 'assistant'::public.app_role)
  );
