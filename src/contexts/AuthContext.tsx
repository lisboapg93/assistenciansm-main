import { useCallback, useEffect, useMemo, useRef, useState, ReactNode } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { getErrorMessage, logApplicationError } from "@/lib/errorLogging";
import { resolveEffectiveRole, type AppRole } from "@/lib/permissions";
import {
  clearLastActivity,
  isInactivityExpired,
  markLoginAttemptActivity,
  shouldIgnoreIncomingSession,
  useAuthInactivity,
} from "@/hooks/useAuthInactivity";
import { AuthContext, type AuthContextType } from "@/contexts/authContextValue";

const ROLE_REQUEST_TIMEOUT_MS = 10_000;
const MISSING_PROFILE_MESSAGE = "Sua conta não possui um perfil de acesso. Contate o responsável pelo sistema.";
const UNCONFIRMED_SESSION_MESSAGE = "Não foi possível confirmar sua sessão. Tente novamente.";
// Tempo máximo que o logout (e um login logo em seguida) espera pela revogação
// remota antes de remover a sessão local por conta própria.
const SIGN_OUT_TIMEOUT_MS = 5_000;
// Revoga somente esta sessão. O escopo global derrubaria também os outros
// dispositivos da conta (inclusive contas compartilhadas) a cada logout.
const SIGN_OUT_SCOPE = "local" as const;

// Mesmo formato de chave usado pelo cliente Supabase (`sb-<ref>-auth-token`).
const AUTH_STORAGE_KEY = `sb-${new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split(".")[0]}-auth-token`;

// Marca persistente de logout: sobrevive a recarregar/fechar a aba antes de a
// revogação terminar e é vista pelas outras abas (evento "storage").
const LOGGED_OUT_MARKER_KEY = "nsm-auth-logged-out";

const isLoggedOutMarked = () => localStorage.getItem(LOGGED_OUT_MARKER_KEY) !== null;

/** Access token salvo, lido sem passar pelo lock do cliente. */
function readPersistedAccessToken(): string | null {
  try {
    const stored = JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) ?? "null") as { access_token?: unknown } | null;
    return typeof stored?.access_token === "string" ? stored.access_token : null;
  } catch {
    return null;
  }
}

function removePersistedAuthSession() {
  localStorage.removeItem(AUTH_STORAGE_KEY);
  localStorage.removeItem(`${AUTH_STORAGE_KEY}-code-verifier`);
  localStorage.removeItem(`${AUTH_STORAGE_KEY}-user`);
}

class MissingProfileError extends Error {
  constructor() {
    super(MISSING_PROFILE_MESSAGE);
    this.name = "MissingProfileError";
  }
}

/** Erros que indicam que a sessão não vale mais — não adianta manter o papel em cache. */
function isPermanentRoleError(error: unknown) {
  if (error instanceof MissingProfileError) return true;
  if (!error || typeof error !== "object") return false;
  const record = error as { status?: unknown; code?: unknown; message?: unknown };
  const status = Number(record.status);
  if (status === 401 || status === 403) return true;

  const code = String(record.code || "").toUpperCase();
  const message = String(record.message || "").toLowerCase();
  return code === "PGRST301" || /\b(jwt|token)\b.*\b(expir|inválid|invalid|malformed)\b/.test(message);
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** Aguarda a promessa por no máximo `ms`; nunca rejeita. */
function settleWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timeoutId = window.setTimeout(resolve, ms);
    promise.then(
      () => { window.clearTimeout(timeoutId); resolve(); },
      () => { window.clearTimeout(timeoutId); resolve(); },
    );
  });
}

/**
 * Revoga no servidor a sessão dona do token informado e devolve o erro, se
 * houver. Não usa supabase.auth.signOut(): ao terminar, ele apaga a sessão que
 * estiver salva naquele momento, que pode ser a de um login feito enquanto a
 * revogação demorava. A remoção local fica com quem chama.
 */
async function revokeToken(accessToken: string | null): Promise<unknown> {
  if (!accessToken) return null;
  try {
    const { error } = await supabase.auth.admin.signOut(accessToken, SIGN_OUT_SCOPE);
    return error ?? null;
  } catch (error) {
    return error;
  }
}

/**
 * Revoga a sessão persistida. Em caso de falha, registra o erro enquanto o
 * token ainda está salvo (`log_application_error` exige `auth.uid()`) e só
 * então remove a sessão local.
 */
async function revokePersistedSession(accessToken: string | null, ownsStoredSession: () => boolean): Promise<void> {
  const error = await revokeToken(accessToken);
  try {
    if (error) {
      await logApplicationError(error, {
        location: "AuthContext.signOut", operation: "auth", entity: "session",
      });
    }
  } finally {
    // Um login feito enquanto a revogação demorava é dono da sessão salva agora.
    if (ownsStoredSession()) removePersistedAuthSession();
  }
}

async function requestUserRole(userId: string): Promise<AppRole> {
  const timeoutController = new AbortController();
  const timeoutId = window.setTimeout(() => timeoutController.abort(), ROLE_REQUEST_TIMEOUT_MS);
  try {
    const { data, error } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", userId)
      .abortSignal(timeoutController.signal);
    if (error) throw error;

    const role = resolveEffectiveRole(data?.map(({ role }) => role) ?? []);
    if (!role) throw new MissingProfileError();
    return role;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [userRole, setUserRole] = useState<AppRole | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  // Identifica o evento de auth vigente. Respostas de consultas iniciadas por
  // um evento anterior (ex.: SIGNED_IN de outra conta logo após SIGNED_OUT)
  // são descartadas para não sobrescrever o papel da conta correta.
  const authEventIdRef = useRef(0);
  const activeUserIdRef = useRef<string | null>(null);
  const userRoleRef = useRef<AppRole | null>(null);
  const signingOutRef = useRef(false);
  // Após um logout, sessões que chegarem sem login explícito (ex.: renovação de
  // token que terminou depois do logout) são descartadas.
  // Começa bloqueado se a aba anterior saiu sem terminar de remover o token.
  const blockedAfterLogoutRef = useRef(isLoggedOutMarked());
  const signOutOperationIdRef = useRef(0);
  const pendingRevocationRef = useRef<Promise<void> | null>(null);
  const discardingStaleSessionRef = useRef(false);
  const roleRequestRef = useRef<{ userId: string; promise: Promise<void> } | null>(null);

  const clearAuthState = useCallback(() => {
    ++authEventIdRef.current;
    activeUserIdRef.current = null;
    userRoleRef.current = null;
    roleRequestRef.current = null;
    queryClient.clear();
    setUser(null);
    setSession(null);
    setUserRole(null);
    setAuthError(null);
    setIsLoading(false);
  }, [queryClient]);

  const isIncomingSessionBlocked = useCallback((hasSession: boolean) =>
    shouldIgnoreIncomingSession(hasSession, {
      signingOut: signingOutRef.current,
      blockedAfterLogout: blockedAfterLogoutRef.current,
    }), []);

  const signOut = useCallback(async () => {
    if (signingOutRef.current) return;

    const operationId = ++signOutOperationIdRef.current;
    const isCurrentOperation = () => signOutOperationIdRef.current === operationId;
    signingOutRef.current = true;
    blockedAfterLogoutRef.current = true;
    const accessToken = readPersistedAccessToken();
    localStorage.setItem(LOGGED_OUT_MARKER_KEY, String(Date.now()));
    // Antes de tudo: nenhuma renovação nova pode começar durante o logout.
    void supabase.auth.stopAutoRefresh().catch(() => undefined);
    // A tela é bloqueada na hora; o token salvo só sai após a revogação (ou o
    // limite de espera), quando as outras abas também saem pelo evento "storage".
    clearAuthState();
    clearLastActivity();

    const revocation = revokePersistedSession(accessToken, isCurrentOperation).finally(() => {
      if (pendingRevocationRef.current === revocation) pendingRevocationRef.current = null;
    });
    pendingRevocationRef.current = revocation;
    try {
      await settleWithin(revocation, SIGN_OUT_TIMEOUT_MS);
    } finally {
      // Um login iniciado nesse meio-tempo é dono da sessão salva agora.
      if (isCurrentOperation()) {
        removePersistedAuthSession();
        signingOutRef.current = false;
      }
    }
  }, [clearAuthState]);

  // Sessão que voltou ao armazenamento depois do logout (renovação atrasada,
  // inclusive de outra aba): revoga e remove, fora do callback de auth.
  const discardStaleSession = useCallback(() => {
    if (discardingStaleSessionRef.current) return;
    discardingStaleSessionRef.current = true;
    setTimeout(() => {
      const stillStale = !signingOutRef.current && isIncomingSessionBlocked(true);
      if (!stillStale) {
        discardingStaleSessionRef.current = false;
        return;
      }
      // revokeToken nunca rejeita.
      void revokeToken(readPersistedAccessToken()).then(() => {
        // Reconfere: um login pode ter começado enquanto a revogação corria.
        if (isIncomingSessionBlocked(true)) removePersistedAuthSession();
        discardingStaleSessionRef.current = false;
      });
    }, 0);
  }, [isIncomingSessionBlocked]);

  const fetchUserRole = useCallback(async (userId: string, eventId: number) => {
    const isCurrentEvent = () => authEventIdRef.current === eventId;
    try {
      const role = await requestUserRole(userId);
      if (!isCurrentEvent()) return;
      // Mudança de papel invalida dados carregados com as permissões antigas.
      if (userRoleRef.current && userRoleRef.current !== role) queryClient.clear();
      userRoleRef.current = role;
      setUserRole(role);
      setAuthError(null);
    } catch (error) {
      if (!isCurrentEvent()) return;
      void logApplicationError(error, {
        location: "AuthContext.fetchUserRole",
        operation: "read",
        entity: "user_roles",
        entityId: userId,
      });
      // Falha transitória (rede, timeout) ao revalidar não pode expulsar quem já
      // tem papel conhecido: a tela de erro desmontaria o formulário em edição.
      if (userRoleRef.current && !isPermanentRoleError(error)) return;
      queryClient.clear();
      userRoleRef.current = null;
      setUserRole(null);
      setAuthError(getErrorMessage(error));
    }
  }, [queryClient]);

  const retryUserRole = useCallback(async () => {
    const userId = activeUserIdRef.current;
    if (!userId || signingOutRef.current) return;
    if (roleRequestRef.current?.userId === userId) return roleRequestRef.current.promise;

    const eventId = ++authEventIdRef.current;
    if (!userRoleRef.current) setIsLoading(true);
    const promise = fetchUserRole(userId, eventId).finally(() => {
      if (authEventIdRef.current !== eventId) return;
      roleRequestRef.current = null;
      setIsLoading(false);
    });
    roleRequestRef.current = { userId, promise };
    return promise;
  }, [fetchUserRole]);

  // Ponto único de transição de autenticação, usado pelo listener do Supabase
  // e pelo retorno do login (o listener é assíncrono; confirmar aqui a sessão
  // devolvida evita que a tela volte ao formulário antes do evento chegar).
  const synchronizeAuthState = useCallback((nextSession: Session | null) => {
    if (isIncomingSessionBlocked(!!nextSession)) return;
    if (!nextSession) {
      clearAuthState();
      return;
    }

    if (isInactivityExpired()) {
      // Pode estar dentro do listener de auth, que roda sob o lock do cliente:
      // o logout (que chama supabase.auth.*) vai para fora do callback.
      blockedAfterLogoutRef.current = true;
      setTimeout(() => void signOut(), 0);
      return;
    }

    setSession(nextSession);
    const nextUserId = nextSession.user.id;
    // SIGNED_IN repetido e TOKEN_REFRESHED não desmontam a página atual.
    if (activeUserIdRef.current === nextUserId) return;

    ++authEventIdRef.current;
    queryClient.clear();
    activeUserIdRef.current = nextUserId;
    userRoleRef.current = null;
    setIsLoading(true);
    setUser(nextSession.user);
    setUserRole(null);
    setAuthError(null);
    setTimeout(() => void retryUserRole(), 0);
  }, [clearAuthState, retryUserRole, queryClient, signOut, isIncomingSessionBlocked]);

  useEffect(() => {
    // INITIAL_SESSION é emitido logo após o subscribe e cobre a verificação
    // inicial. Não chame getSession() em paralelo: se resolvesse depois de um
    // SIGNED_IN, sobrescreveria o estado com a sessão antiga.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (isIncomingSessionBlocked(!!nextSession)) {
        // Durante o logout desta aba, a própria revogação remove a sessão.
        if (!signingOutRef.current) discardStaleSession();
        return;
      }
      synchronizeAuthState(nextSession);
      // Renovação de token também revalida o papel (pode ter sido alterado).
      if (event === "TOKEN_REFRESHED" && nextSession) setTimeout(() => void retryUserRole(), 0);
    });

    // As outras abas percebem o logout pela remoção do token no localStorage
    // (`key === null` é um clear()) e passam a recusar sessões sem login novo.
    const handleAuthStorage = (event: StorageEvent) => {
      const tokenRemoved = event.key === AUTH_STORAGE_KEY && event.newValue === null;
      const loggedOutElsewhere = event.key === LOGGED_OUT_MARKER_KEY && event.newValue !== null;
      if (!tokenRemoved && !loggedOutElsewhere && event.key !== null) return;
      blockedAfterLogoutRef.current = true;
      synchronizeAuthState(null);
    };
    window.addEventListener("storage", handleAuthStorage);

    return () => {
      subscription.unsubscribe();
      window.removeEventListener("storage", handleAuthStorage);
    };
  }, [synchronizeAuthState, retryUserRole, isIncomingSessionBlocked, discardStaleSession]);

  useEffect(() => {
    const revalidate = () => {
      if (document.visibilityState === "hidden" || !activeUserIdRef.current) return;
      if (isInactivityExpired()) {
        void signOut();
        return;
      }
      void retryUserRole();
    };
    window.addEventListener("focus", revalidate);
    document.addEventListener("visibilitychange", revalidate);
    return () => {
      window.removeEventListener("focus", revalidate);
      document.removeEventListener("visibilitychange", revalidate);
    };
  }, [retryUserRole, signOut]);

  const signIn = useCallback(async (email: string, password: string) => {
    // A revogação ainda em curso removeria a sessão nova ao terminar; espera
    // por ela, com limite para que um servidor lento não trave o login.
    const pendingRevocation = pendingRevocationRef.current;
    if (pendingRevocation) await settleWithin(pendingRevocation, SIGN_OUT_TIMEOUT_MS);
    ++signOutOperationIdRef.current;
    signingOutRef.current = false;
    // Registrada antes do login: a sessão nova passa pela trava pós-logout.
    const undoLoginActivity = markLoginAttemptActivity();

    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (!error && data.session) {
        blockedAfterLogoutRef.current = false;
        localStorage.removeItem(LOGGED_OUT_MARKER_KEY);
        // O logout parou a renovação automática; o login explícito a retoma.
        void supabase.auth.startAutoRefresh().catch(() => undefined);
        synchronizeAuthState(data.session);
        return { error: null };
      }
      undoLoginActivity();
      return { error: error ?? new Error(UNCONFIRMED_SESSION_MESSAGE) };
    } catch (error) {
      undoLoginActivity();
      return { error: toError(error) };
    }
  }, [synchronizeAuthState]);

  useAuthInactivity(user, signOut);

  const value = useMemo<AuthContextType>(() => ({
    user,
    session,
    isAuthenticated: !!user,
    isLoading,
    authError,
    retryUserRole,
    userRole,
    isEditor: userRole === "editor",
    isAssistant: userRole === "assistant",
    signIn,
    signOut,
  }), [user, session, isLoading, authError, retryUserRole, userRole, signIn, signOut]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
