import { brazilianIsoDate } from "@/lib/date";
import { isStockQuantity } from "@/lib/stockQuantity";
import type { MovementType, StockMovement } from "@/types/database";

/** Movimentações registradas manualmente no lote (change_vegetal_stock). */
export type ManualStockOperation = Extract<MovementType, "Saída" | "Ajuste">;

const toCentiliters = (value: number) => Math.round(value * 100);

export function isIncomingMovement(type: MovementType): boolean {
  return type === "Entrada" || type === "Saldo";
}

export function isOutgoingMovement(type: MovementType): boolean {
  return type === "Saída" || type === "Consumo";
}

/**
 * Efeito da movimentação no saldo do lote. Em "Ajuste" o banco grava
 * `saldo anterior - novo saldo` (change_vegetal_stock): valor positivo reduz o
 * estoque e negativo o aumenta.
 */
export function getMovementEffect(type: MovementType, quantity: number): number {
  if (isIncomingMovement(type)) return Math.abs(quantity);
  if (type === "Ajuste") return -quantity;
  return -Math.abs(quantity);
}

/**
 * "Consumo" e "Saldo" de sessão são gravados à meia-noite UTC do dia da sessão
 * (register_session_with_consumption), como session.date. Lidos no fuso de
 * Fortaleza cairiam no dia anterior; por isso usam o dia civil UTC.
 */
export function isSessionDayMovement(movement: Pick<StockMovement, "type" | "date">): boolean {
  if (movement.type !== "Consumo" && movement.type !== "Saldo") return false;
  const date = new Date(movement.date);
  return !Number.isNaN(date.getTime())
    && date.getUTCHours() === 0
    && date.getUTCMinutes() === 0
    && date.getUTCSeconds() === 0
    && date.getUTCMilliseconds() === 0;
}

/** Dia civil (YYYY-MM-DD) em que a movimentação aconteceu. */
export function getMovementCalendarDate(movement: Pick<StockMovement, "type" | "date">): string {
  return isSessionDayMovement(movement)
    ? new Date(movement.date).toISOString().slice(0, 10)
    : brazilianIsoDate(movement.date);
}

export type StockMovementWithBalance = StockMovement & { effect: number; balance: number };

/**
 * Reconstrói o saldo após cada movimentação partindo do saldo atual do lote e
 * voltando no tempo. A ordem é a de gravação (created_at), não `date`: consumo
 * de sessão leva a data da sessão (meia-noite UTC, às vezes retroativa), mas é
 * aplicado ao saldo no momento do registro. A conta é feita em centilitros
 * para não acumular erro de ponto flutuante ao longo do histórico.
 */
export function getMovementsWithBalance(
  movements: StockMovement[] | undefined,
  currentQuantity: number,
): StockMovementWithBalance[] {
  if (!movements) return [];

  let balanceAfterMovement = toCentiliters(Number(currentQuantity || 0));
  const reverseChronological = [...movements].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      || new Date(b.date).getTime() - new Date(a.date).getTime(),
  );

  return reverseChronological.map((movement) => {
    const effect = getMovementEffect(movement.type, Number(movement.quantity));
    const withBalance = { ...movement, effect, balance: Math.max(0, balanceAfterMovement) / 100 };
    balanceAfterMovement -= toCentiliters(effect);
    return withBalance;
  });
}

/**
 * Valida uma saída (quantidade retirada) ou ajuste (novo saldo) contra o saldo
 * atual do lote, com as mesmas regras de change_vegetal_stock. Retorna a
 * mensagem de erro ou `null` quando a operação é válida.
 */
export function validateManualStockChange(
  operation: ManualStockOperation,
  quantity: number,
  availableQuantity: number,
): string | null {
  if (operation === "Saída") {
    if (!isStockQuantity(quantity)) return "Informe quantidade positiva com no máximo 2 casas decimais.";
    if (quantity > availableQuantity) return "A quantidade informada é maior que o saldo disponível.";
    return null;
  }

  if (!isStockQuantity(quantity, true)) return "Informe quantidade válida com no máximo 2 casas decimais.";
  if (quantity === availableQuantity) return "A nova quantidade deve ser diferente do saldo atual.";
  return null;
}

export function buildMovementDetails(reason: string, defaultReason: string, registeredBy: string): string {
  const trimmedReason = reason.trim() || defaultReason;
  const trimmedRegisteredBy = registeredBy.trim();
  return trimmedRegisteredBy
    ? `${trimmedReason} - Registrado por: ${trimmedRegisteredBy}`
    : trimmedReason;
}
