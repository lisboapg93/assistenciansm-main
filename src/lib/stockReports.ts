import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { getMovementCalendarDate, getMovementEffect } from "@/lib/stockMovements";
import type { StockMovement } from "@/types/database";

const toCentiliters = (value: number) => Math.round(value * 100);

/**
 * Consumo real de cada sessão segundo o livro razão: soma das saídas "Consumo"
 * menos o "Saldo" devolvido em sessões unidas. Usado quando a sessão não está
 * no mapa recebido (por exemplo, sessão de outro ano que o filtro de sessões).
 */
const getMovementYear = (m: StockMovement) => Number(getMovementCalendarDate(m).slice(0, 4));

// Consumo de sessão excluída e o estorno dele se anulam; contá-los mostraria
// consumo e entrada que não aconteceram.
const countsInReports = (m: StockMovement) => !m.session_deleted;

function getLedgerConsumptionBySessionId(movements: StockMovement[]): Map<string, number> {
  const centilitersBySession = new Map<string, number>();
  movements.forEach((m) => {
    if (!m.session_id || (m.type !== "Consumo" && m.type !== "Saldo")) return;
    const signed = toCentiliters(Math.abs(Number(m.quantity))) * (m.type === "Consumo" ? 1 : -1);
    centilitersBySession.set(m.session_id, (centilitersBySession.get(m.session_id) ?? 0) + signed);
  });
  return new Map(
    [...centilitersBySession].map(([sessionId, centiliters]) => [sessionId, Math.max(0, centiliters) / 100]),
  );
}

function createSessionConsumptionResolver(
  movements: StockMovement[],
  consumptionBySessionId: ReadonlyMap<string, number>,
) {
  let ledger: Map<string, number> | undefined;
  return (sessionId: string) => {
    const known = consumptionBySessionId.get(sessionId);
    if (known !== undefined) return known;
    ledger ??= getLedgerConsumptionBySessionId(movements);
    return ledger.get(sessionId) ?? 0;
  };
}

export function getMovementsByType(
  movements: StockMovement[] | undefined,
  year: number,
  consumptionBySessionId: ReadonlyMap<string, number>,
) {
  if (!movements) return [];

  const yearMovements = movements.filter((m) => countsInReports(m) && getMovementYear(m) === year);

  const counts: Record<string, { type: string; quantidade: number; litros: number }> = {};
  const getSessionConsumption = createSessionConsumptionResolver(movements, consumptionBySessionId);
  const consumedSessions = new Set<string>();
  yearMovements.forEach((m) => {
    if (!counts[m.type]) {
      counts[m.type] = { type: m.type, quantidade: 0, litros: 0 };
    }
    counts[m.type].quantidade += 1;
    if (m.type !== "Consumo" || !m.session_id || consumedSessions.has(m.session_id)) {
      counts[m.type].litros += m.type === "Consumo" && m.session_id
        ? 0
        : Math.abs(m.quantity);
      return;
    }

    consumedSessions.add(m.session_id);
    counts[m.type].litros += getSessionConsumption(m.session_id);
  });

  return Object.values(counts).sort((a, b) => b.litros - a.litros);
}

const MONTH_LABELS = Array.from({ length: 12 }, (_, monthIndex) =>
  format(new Date(2000, monthIndex, 1), "MMM", { locale: ptBR }));

/**
 * Evolução mensal do estoque. Mostra todos os meses do ano (até o mês atual,
 * no ano corrente), inclusive os sem movimentação. O saldo de cada mês é
 * reconstruído de trás para frente a partir do estoque atual: o histórico
 * antigo pode estar incompleto (lotes anteriores ao livro de movimentações),
 * mas o estoque atual e as movimentações recentes são confiáveis.
 */
export function getStockEvolution(
  movements: StockMovement[] | undefined,
  year: number,
  currentStock: number,
  consumptionBySessionId: ReadonlyMap<string, number>,
  currentYear: number,
  currentMonthIndex = 11,
) {
  if (!movements || year > currentYear) return [];

  const reportMovements = movements.filter(countsInReports);
  const yearMovements = reportMovements.filter((m) => getMovementYear(m) === year);
  if (yearMovements.length === 0) return [];

  const effectOf = (m: StockMovement) => toCentiliters(getMovementEffect(m.type, Number(m.quantity)));
  const lastMonthIndex = year === currentYear ? currentMonthIndex : 11;
  // Efeito (centilitros) de tudo que veio depois do último mês exibido.
  let laterEffect = reportMovements
    .filter((m) => getMovementYear(m) > year)
    .reduce((sum, m) => sum + effectOf(m), 0);

  const monthlyData = Array.from({ length: lastMonthIndex + 1 }, (_, monthIndex) => ({
    month: MONTH_LABELS[monthIndex],
    entrada: 0,
    saida: 0,
    consumo: 0,
    ledgerDelta: 0,
  }));
  const consumedSessions = new Set<string>();
  const getSessionConsumption = createSessionConsumptionResolver(movements, consumptionBySessionId);

  yearMovements.forEach((m) => {
    const monthData = monthlyData[Number(getMovementCalendarDate(m).slice(5, 7)) - 1];
    // Datada depois do mês atual (não deveria existir): entra só no saldo.
    if (!monthData) {
      laterEffect += effectOf(m);
      return;
    }

    monthData.ledgerDelta += effectOf(m);

    if (m.type === "Entrada") {
      monthData.entrada += Math.abs(Number(m.quantity));
    } else if (m.type === "Saída") {
      monthData.saida += Math.abs(Number(m.quantity));
    } else if (m.type === "Ajuste") {
      if (Number(m.quantity) >= 0) monthData.saida += Number(m.quantity);
      else monthData.entrada += Math.abs(Number(m.quantity));
    } else if (m.type === "Consumo") {
      if (!m.session_id) {
        monthData.consumo += Math.abs(Number(m.quantity));
      } else if (!consumedSessions.has(m.session_id)) {
        consumedSessions.add(m.session_id);
        monthData.consumo += getSessionConsumption(m.session_id);
      }
    }
  });

  // Saldo ao fim de cada mês = estoque atual - efeito de tudo que veio depois.
  const balances: number[] = [];
  let balanceAfterMonth = toCentiliters(currentStock) - laterEffect;
  for (let index = monthlyData.length - 1; index >= 0; index -= 1) {
    balances[index] = balanceAfterMonth;
    balanceAfterMonth -= monthlyData[index].ledgerDelta;
  }

  return monthlyData.map((data, index) => ({
    month: data.month,
    entrada: Number(data.entrada.toFixed(2)),
    saida: Number(data.saida.toFixed(2)),
    consumo: Number(data.consumo.toFixed(2)),
    saldo: Math.max(0, balances[index]) / 100,
  }));
}
