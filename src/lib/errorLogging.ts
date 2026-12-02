import { supabase } from "@/integrations/supabase/client";
import {
  getErrorCode, getErrorConstraint, getErrorDiagnostics, getRawErrorMessage,
  getUniqueViolationEntity, sanitizeLogText, SENSITIVE_LOG_FIELD_PATTERN,
} from "@/lib/errorDiagnostics";
import { explainError } from "@/lib/errorExplanation";

export { getUniqueViolationEntity } from "@/lib/errorDiagnostics";

type ErrorLogMetadataValue = string | number | boolean | null;
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = { [key: string]: JsonValue };

type ErrorLogOperation = "create" | "read" | "update" | "delete" | "import" | "auth";
type MutatingOperation = Extract<ErrorLogOperation, "create" | "update" | "delete" | "import">;

const MUTATING_OPERATIONS: ReadonlySet<ErrorLogOperation> = new Set<MutatingOperation>(["create", "update", "delete", "import"]);

const isMutatingOperation = (operation: ErrorLogOperation | undefined): operation is MutatingOperation =>
  operation !== undefined && MUTATING_OPERATIONS.has(operation);

export interface ErrorLogContext {
  location: string;
  operation?: ErrorLogOperation;
  entity?: string;
  entityId?: string;
  metadata?: Record<string, ErrorLogMetadataValue>;
  inputPayload?: unknown;
}

// Mensagens já traduzidas por getErrorMessage. Evita traduzir duas vezes: a
// segunda passada não reconhecia a frase e a trocava pelo texto genérico.
const publicErrors = new WeakSet<Error>();

const PORTUGUESE_PUBLIC_PREFIX = /^(?:não|nao|já|ja|preencha|informe|selecione|você|voce|sem permissão|quantidade|lote|fontes|uma ou mais|a mesma pessoa|o mestre|o explanador|o dirigente|o segundo|explanador e leitor|participantes|grupo de|total de|dados da|operação|a edição|a nova|sessão|esta sessão|este registro|o registro|a sessão|os dados|a quantidade|o consumo|saldo|estoque|tipo de sessão|transmissão|transmissao)(?:\s|$|[.:])/iu;
const DOMAIN_VALIDATION_PREFIX = /^(?:consumo (?:inválido|deve ser positivo)|tipo de movimentação inválido|a transmissão exige)(?:\s|$|[.:])/iu;
const TECHNICAL_ENGLISH_ERROR = /\b(?:column|relation|function|table|schema|constraint|syntax|permission|operator|violates|does not exist|cannot|invalid input|error at|json object)\b/i;

// Só repassa mensagens públicas que começam como texto de domínio em português.
// Palavras isoladas como "tipo" e "consumo" também aparecem em erros técnicos
// do Postgres e não devem chegar ao usuário.
function isPortugueseMessage(message: string): boolean {
  const normalized = message.trim().toLocaleLowerCase("pt-BR");
  return (PORTUGUESE_PUBLIC_PREFIX.test(normalized) || DOMAIN_VALIDATION_PREFIX.test(normalized))
    && !TECHNICAL_ENGLISH_ERROR.test(message);
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error && publicErrors.has(error)) return error.message;

  const rawMessage = getRawErrorMessage(error).trim();
  const normalizedMessage = rawMessage.toLocaleLowerCase("en-US");
  const errorCode = getErrorCode(error)?.toUpperCase();

  const duplicateEntity = getUniqueViolationEntity(error);
  if (duplicateEntity === "session") return "Esta sessão já foi registrada.";
  if (duplicateEntity === "members") return "Já existe um membro com este nome.";
  if (!rawMessage) return "Ocorreu um erro inesperado. Tente novamente.";

  if (errorCode === "PGRST202") {
    return "Uma função necessária do sistema não está disponível no momento.";
  }
  if (errorCode === "PGRST116") {
    return "O registro solicitado não foi encontrado.";
  }

  if (normalizedMessage.includes("invalid login credentials")) {
    return "E-mail ou senha inválidos.";
  }
  if (normalizedMessage.includes("email not confirmed")) {
    return "Confirme seu e-mail antes de entrar.";
  }
  if (normalizedMessage.includes("jwt expired") || normalizedMessage.includes("refresh token")) {
    return "Sua sessão expirou. Entre novamente para continuar.";
  }
  if (
    normalizedMessage.includes("failed to fetch") ||
    normalizedMessage.includes("network request failed") ||
    normalizedMessage.includes("load failed") ||
    normalizedMessage.includes("networkerror") ||
    normalizedMessage.includes("fetch failed")
  ) {
    return "Não foi possível conectar ao sistema. Verifique sua internet e tente novamente.";
  }
  if (normalizedMessage.includes("rate limit") || normalizedMessage.includes("too many requests")) {
    return "Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente novamente.";
  }
  if (normalizedMessage.includes("duplicate key") || normalizedMessage.includes("unique constraint")) {
    return "Já existe um registro cadastrado com estes dados.";
  }
  if (normalizedMessage.includes("foreign key constraint")) {
    return "Não é possível concluir porque este registro está vinculado a outro.";
  }
  if (normalizedMessage.includes("not-null constraint")) {
    return "Preencha todos os campos obrigatórios.";
  }
  if (normalizedMessage.includes("check constraint")) {
    return "Os dados informados não são válidos.";
  }
  if (
    normalizedMessage.includes("row-level security") ||
    normalizedMessage.includes("permission denied") ||
    normalizedMessage.includes("not authorized") ||
    normalizedMessage.includes("unauthorized")
  ) {
    return "Você não tem permissão para realizar esta operação.";
  }
  if (normalizedMessage.includes("insufficient") || normalizedMessage.includes("not enough")) {
    return "Estoque insuficiente para concluir a operação.";
  }
  if (normalizedMessage.includes("pgrst202") || (normalizedMessage.includes("function") && normalizedMessage.includes("does not exist"))) {
    return "Uma função necessária do sistema não está disponível no momento.";
  }
  if (normalizedMessage.includes("pgrst116") || normalizedMessage.includes("0 rows")) {
    return "O registro solicitado não foi encontrado.";
  }

  // Erros do Postgres em inglês que citam tabelas como "vegetal" já foram
  // traduzidos acima; só mensagens em português chegam aqui como estão.
  if (isPortugueseMessage(rawMessage)) return rawMessage;

  return "Ocorreu um erro inesperado ao processar a operação. Tente novamente.";
}

function sanitizePayload(value: unknown, depth = 0): JsonValue {
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return sanitizeLogText(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (depth >= 5) return "[profundidade máxima]";

  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => sanitizePayload(item, depth + 1));
  }

  if (typeof value === "object") {
    const payload: JsonObject = {};
    for (const [key, item] of Object.entries(value)) {
      payload[key] = SENSITIVE_LOG_FIELD_PATTERN.test(key)
        ? "[oculto]"
        : sanitizePayload(item, depth + 1);
    }
    return payload;
  }

  return String(value).slice(0, 1000);
}

type OperationFailureLogRpc = (
  functionName: "log_operation_failure",
  args: {
    p_error_code: string | null;
    p_error_location: string;
    p_error_message: string;
    p_entity: string;
    p_entity_id: string | null;
    p_input_payload: JsonObject;
    p_metadata: JsonObject;
    p_operation: MutatingOperation;
  },
) => Promise<{ data: string | null; error: { message: string } | null }>;

function buildLogMetadata(error: unknown, context: ErrorLogContext): JsonObject {
  const safeContext = sanitizePayload(context.metadata ?? {}) as JsonObject;
  const explanation = explainError({
    code: getErrorCode(error),
    message: getRawErrorMessage(error),
    constraint: getErrorConstraint(error),
    location: context.location,
    operation: context.operation,
    entity: context.entity,
  });
  return {
    ...safeContext,
    ...getErrorDiagnostics(error),
    error_category: explanation.category,
    error_summary: explanation.summary,
    error_cause: explanation.cause,
    error_recommended_action: explanation.recommendedAction,
    error_location_label: explanation.location,
  };
}

async function logOperationFailure(error: unknown, context: ErrorLogContext, metadata: JsonObject): Promise<void> {
  const { operation } = context;
  if (!isMutatingOperation(operation)) return;

  const inputPayload = sanitizePayload(context.inputPayload ?? {});
  const rpc = supabase.rpc.bind(supabase) as unknown as OperationFailureLogRpc;

  try {
    const { error: loggingError } = await rpc("log_operation_failure", {
      p_error_code: getErrorCode(error),
      p_error_location: context.location,
      p_error_message: sanitizeLogText(getErrorMessage(error)),
      p_entity: context.entity || "unknown",
      p_entity_id: context.entityId || null,
      p_input_payload: typeof inputPayload === "object" && !Array.isArray(inputPayload)
        ? inputPayload as JsonObject
        : {},
      p_metadata: metadata,
      p_operation: operation,
    });

    if (loggingError) {
      console.error("[operation-error-logging] Não foi possível persistir o log", getErrorDiagnostics(loggingError));
    }
  } catch (loggingError) {
    console.error("[operation-error-logging] Falha inesperada ao persistir o log", getErrorDiagnostics(loggingError));
  }
}

export async function logApplicationError(
  error: unknown,
  context: ErrorLogContext,
): Promise<void> {
  const message = sanitizeLogText(getErrorMessage(error));
  const metadata = buildLogMetadata(error, context);

  console.error(`[${context.location}] ${message}`, metadata);

  try {
    const { error: loggingError } = await supabase.rpc("log_application_error", {
      p_error_message: message,
      p_error_location: context.location,
      p_operation: context.operation,
      p_entity: context.entity,
      p_entity_id: context.entityId,
      p_metadata: metadata,
    });

    if (loggingError) {
      console.error("[error-logging] Não foi possível persistir o log", getErrorDiagnostics(loggingError));
    }
  } catch (loggingError) {
    // O registro de um log nunca deve esconder ou substituir o erro original.
    console.error("[error-logging] Falha inesperada ao persistir o log", getErrorDiagnostics(loggingError));
  }

  await logOperationFailure(error, context, metadata);
}

function toPublicError(error: unknown): Error {
  const publicError = new Error(getErrorMessage(error));
  publicErrors.add(publicError);
  const code = getErrorCode(error);
  const constraint = getErrorConstraint(error);
  if (code) Object.assign(publicError, { code });
  if (constraint) Object.assign(publicError, { constraint });
  return publicError;
}

export async function logAndThrow(
  error: unknown,
  context: ErrorLogContext,
): Promise<never> {
  await logApplicationError(error, context);
  throw toPublicError(error);
}

// Falhas de leitura dentro de queryFn são repetidas pelo React Query (retry).
// O log fica pendente no erro público e só é gravado por logQueryError, chamado
// pelo QueryCache quando a consulta falha de vez — um registro por falha final.
const pendingQueryLogs = new WeakMap<Error, { cause: unknown; context: ErrorLogContext }>();

/** Lança o erro público de uma queryFn, adiando o log para a falha final. */
export function throwQueryError(error: unknown, context: ErrorLogContext): never {
  const publicError = toPublicError(error);
  pendingQueryLogs.set(publicError, { cause: error, context });
  throw publicError;
}

/** Grava o log pendente de throwQueryError; demais erros são ignorados. */
export async function logQueryError(error: unknown): Promise<void> {
  if (!(error instanceof Error)) return;
  const pending = pendingQueryLogs.get(error);
  if (!pending) return;
  pendingQueryLogs.delete(error);
  await logApplicationError(pending.cause, pending.context);
}

export interface AuthErrorLogContext {
  location: string;
  /** Categoria calculada pela tela de login (ex.: supabase_connection). */
  category: string;
}

type AuthErrorLogRpc = (
  functionName: "log_auth_error",
  args: {
    p_error_message: string;
    p_error_location: string;
    p_category: string;
    p_metadata: JsonObject;
  },
) => Promise<{ data: string | null; error: { message: string } | null }>;

/**
 * Registra falhas de autenticação ocorridas sem sessão. log_application_error
 * exige usuário autenticado; log_auth_error aceita anon, mas só grava entradas
 * de autenticação, com tamanho limitado e limite global por minuto.
 */
export async function logAuthError(error: unknown, context: AuthErrorLogContext): Promise<void> {
  const message = sanitizeLogText(getErrorMessage(error));
  const metadata = buildLogMetadata(error, {
    location: context.location,
    operation: "auth",
    entity: "authentication",
    metadata: { category: context.category },
  });

  console.error(`[${context.location}] ${message}`, metadata);

  // Funções fora dos tipos gerados: wrapper tipado até a regeneração de types.ts.
  const rpc = supabase.rpc.bind(supabase) as unknown as AuthErrorLogRpc;
  try {
    const { error: loggingError } = await rpc("log_auth_error", {
      p_error_message: message,
      p_error_location: context.location,
      p_category: context.category,
      p_metadata: metadata,
    });
    if (loggingError) {
      console.error("[auth-error-logging] Não foi possível persistir o log", getErrorDiagnostics(loggingError));
    }
  } catch (loggingError) {
    console.error("[auth-error-logging] Falha inesperada ao persistir o log", getErrorDiagnostics(loggingError));
  }
}
