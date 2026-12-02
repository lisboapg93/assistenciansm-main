import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { parseDbDateToLocal } from "@/lib/date";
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

export function getStockEvolution(
  movements: StockMovement[] | undefined,
  year: number,
  currentStock: number,
  consumptionBySessionId: ReadonlyMap<string, number>,
  currentYear: number,
) {
  if (!movements) return [];

  const reportMovements = movements.filter(countsInReports);
  let accumulatedBalance = reportMovements
    .filter((m) => getMovementYear(m) < year)
    .reduce((sum, m) => sum + getMovementEffect(m.type, Number(m.quantity)), 0);

  const yearMovements = reportMovements.filter((m) => getMovementYear(m) === year);

  if (yearMovements.length === 0) return [];

  // Group by month
  const monthlyData: Record<string, {
    month: string;
    entrada: number;
    saida: number;
    consumo: number;
    ledgerDelta: number;
  }> = {};
  const consumedSessions = new Set<string>();
  const getSessionConsumption = createSessionConsumptionResolver(movements, consumptionBySessionId);

  yearMovements.forEach((m) => {
    const calendarDate = getMovementCalendarDate(m);
    const monthIndex = Number(calendarDate.slice(5, 7)) - 1;
    const monthKey = String(monthIndex).padStart(2, "0");
    if (!monthlyData[monthKey]) {
      monthlyData[monthKey] = {
        month: format(parseDbDateToLocal(calendarDate), "MMM", { locale: ptBR }),
        entrada: 0,
        saida: 0,
        consumo: 0,
        ledgerDelta: 0,
      };
    }

    monthlyData[monthKey].ledgerDelta += getMovementEffect(m.type, Number(m.quantity));

    if (m.type === "Entrada") {
      monthlyData[monthKey].entrada += Math.abs(Number(m.quantity));
    } else if (m.type === "Saída") {
      monthlyData[monthKey].saida += Math.abs(Number(m.quantity));
    } else if (m.type === "Ajuste") {
      if (Number(m.quantity) >= 0) monthlyData[monthKey].saida += Number(m.quantity);
      else monthlyData[monthKey].entrada += Math.abs(Number(m.quantity));
    } else if (m.type === "Consumo") {
      if (!m.session_id) {
        monthlyData[monthKey].consumo += Math.abs(Number(m.quantity));
      } else if (!consumedSessions.has(m.session_id)) {
        consumedSessions.add(m.session_id);
        monthlyData[monthKey].consumo += getSessionConsumption(m.session_id);
      }
    }
  });

  const evolution = Object.keys(monthlyData).sort().map((key) => {
    const data = monthlyData[key];
    accumulatedBalance += data.ledgerDelta;
    return {
      month: data.month,
      entrada: Number(data.entrada.toFixed(2)),
      saida: Number(data.saida.toFixed(2)),
      consumo: Number(data.consumo.toFixed(2)),
      saldo: Number(Math.max(0, accumulatedBalance).toFixed(2)),
    };
  });

  // The current balance must come from the current stock table. The movement
  // ledger is historical and can differ when older entries were corrected.
  if (year === currentYear && evolution.length > 0) {
    evolution[evolution.length - 1].saldo = Number(currentStock.toFixed(2));
  }

  return evolution;
}
