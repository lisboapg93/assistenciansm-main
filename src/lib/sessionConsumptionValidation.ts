import { isStockQuantity, sumStockQuantities } from "@/lib/stockQuantity";
import type { ConsumptionSource, Vegetal } from "@/types/database";

export interface ConsumptionValidationInput {
  sources: ConsumptionSource[];
  isUnited: boolean;
  totalConsumed: number;
  totalAvailable: number;
  hasSourceQuantityMismatch: boolean;
}

export function getConsumptionValidationError(
  { sources, isUnited, totalConsumed, totalAvailable, hasSourceQuantityMismatch }: ConsumptionValidationInput,
  context: "step" | "submit",
): string | null {
  const isSubmit = context === "submit";
  if (sources.length === 0) return isSubmit ? "Selecione pelo menos um vegetal" : "Selecione ao menos um lote de vegetal.";
  if (!isUnited && sources.length !== 1) return isSubmit ? "Selecione apenas um vegetal quando não houver união" : "Sem união, selecione apenas um lote.";

  // Sem união a quantidade da fonte é substituída pelo consumo total no registro.
  const quantityInvalid = isUnited && sources.some((source) => !isStockQuantity(source.amount_available));
  if (isSubmit && quantityInvalid) return "Informe quantidades positivas com no máximo 2 casas decimais para cada vegetal.";
  // Em união a quantidade de cada lote é digitada: acima do saldo é um valor a
  // corrigir no campo. Sem união ela não é usada (vale o saldo atual do lote,
  // via totalAvailable), então não há divergência a reportar.
  if (hasSourceQuantityMismatch && isUnited) return isSubmit
    ? "A quantidade informada para um lote é maior que o saldo do lote. Ajuste-a antes de salvar."
    : "A quantidade informada para um lote é maior que o saldo do lote.";
  if (quantityInvalid) return "Informe quantidades positivas com até duas casas decimais.";
  if (!isStockQuantity(totalConsumed)) return isSubmit
    ? "Informe consumo positivo com no máximo 2 casas decimais."
    : "Informe consumo positivo com até duas casas decimais.";
  if (totalConsumed > totalAvailable) return isSubmit ? "Consumo maior que disponível" : "Consumo maior que saldo disponível.";
  return null;
}

/**
 * Compara as quantidades escolhidas com o saldo atual de cada lote.
 *
 * Em união, a quantidade de cada lote é digitada: um lote que perdeu saldo
 * desde então (ou sumiu da lista) só contribui até o que ainda existe, e a
 * divergência é sinalizada. Sem união, amount_available é só o saldo capturado
 * na seleção (o RPC debita o consumo total do lote): vale o saldo atual.
 */
export function getConsumptionAvailability(
  sources: ConsumptionSource[],
  vegetais: Pick<Vegetal, "id" | "quantity">[],
  isUnited: boolean,
) {
  const quantityById = new Map(vegetais.map((vegetal) => [vegetal.id, Number(vegetal.quantity)]));
  const sourceQuantities = sources.map((source) => ({
    source,
    currentQuantity: quantityById.get(source.vegetal_id) ?? 0,
  }));

  if (!isUnited) {
    return {
      totalAvailable: sumStockQuantities(sourceQuantities.map(({ currentQuantity }) => currentQuantity)),
      hasSourceQuantityMismatch: false,
    };
  }

  return {
    totalAvailable: sumStockQuantities(sourceQuantities.map(({ source, currentQuantity }) =>
      Math.min(source.amount_available, currentQuantity),
    )),
    hasSourceQuantityMismatch: sourceQuantities.some(({ source, currentQuantity }) =>
      source.amount_available > currentQuantity,
    ),
  };
}
