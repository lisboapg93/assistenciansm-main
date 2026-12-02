-- Contas novas não recebem mais o papel 'viewer' automaticamente.
--
-- Antes, qualquer pessoa com a chave publicável (embutida no bundle) podia
-- chamar auth.signUp e ganhar leitura de sessões, membros, estoque e auditoria.
-- Agora o gatilho só cria o perfil; a conta fica sem papel (o app mostra
-- AccessError) até um editor atribuir um papel em public.user_roles.
--
-- Papéis já atribuídos a usuários existentes são preservados.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (user_id, display_name)
  VALUES (NEW.id, COALESCE(NEW.raw_user_meta_data->>'display_name', NEW.email));

  RETURN NEW;
END;
$$;
