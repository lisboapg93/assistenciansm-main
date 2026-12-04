import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  entryPoints: [fileURLToPath(new URL("../src/lib/stockReports.ts", import.meta.url))],
  bundle: true, write: false, format: "cjs", platform: "node",
  tsconfig: fileURLToPath(new URL("../tsconfig.app.json", import.meta.url)),
});
const module = { exports: {} };
new Function("module", "exports", outputFiles[0].text)(module, module.exports);
const { getMovementsByType, getStockEvolution } = module.exports;
const movement = (date, type, quantity, session_id = null) => ({ date, type, quantity, session_id });
const movements = [
  movement("2024-12-01T12:00:00Z", "Entrada", 10),
  movement("2025-01-10T12:00:00Z", "Consumo", 2, "s1"),
  movement("2025-01-10T12:00:00Z", "Consumo", 3, "s1"),
  movement("2025-02-10T12:00:00Z", "Ajuste", -1),
];
const consumption = new Map([["s1", 4]]);
assert.deepEqual(getMovementsByType(movements, 2025, consumption), [
  { type: "Consumo", quantidade: 2, litros: 4 },
  { type: "Ajuste", quantidade: 1, litros: 1 },
]);
// Ano passado: os 12 meses, inclusive os sem movimentação; saldo reconstruído
// de trás para frente a partir do estoque atual (10 - 2 - 3 + 1 = 6).
const evolution = getStockEvolution(movements, 2025, 6, consumption, 2026);
assert.equal(evolution.length, 12);
assert.deepEqual(evolution.slice(0, 3).map(({ month, entrada, consumo, saldo }) => ({ month, entrada, consumo, saldo })), [
  { month: "jan", entrada: 0, consumo: 4, saldo: 5 },
  { month: "fev", entrada: 1, consumo: 0, saldo: 6 },
  { month: "mar", entrada: 0, consumo: 0, saldo: 6 },
]);
assert.equal(evolution.at(-1).month, "dez");
assert.equal(evolution.at(-1).saldo, 6);
// Ano corrente: até o mês atual, que termina no estoque atual.
const currentYearEvolution = getStockEvolution(movements, 2025, 7.25, consumption, 2025, 3);
assert.deepEqual(currentYearEvolution.map(({ month, saldo }) => ({ month, saldo })), [
  { month: "jan", saldo: 6.25 },
  { month: "fev", saldo: 7.25 },
  { month: "mar", saldo: 7.25 },
  { month: "abr", saldo: 7.25 },
]);
// Histórico antigo incompleto (lote sem "Entrada" no livro): o saldo segue o
// estoque atual em vez de zerar no meio do ano.
const partial = getStockEvolution([movement("2025-06-10T12:00:00Z", "Saída", 5)], 2025, 20, new Map(), 2025, 7);
assert.deepEqual(partial.slice(4, 7).map(({ saldo }) => saldo), [25, 20, 20]);
assert.deepEqual(getStockEvolution([], 2025, 0, consumption, 2025), []);

// Sessão unida fora do mapa (ex.: ano diferente do filtro de sessões):
// fontes A 1.0 + B 1.5, saldo 0.5 → consumo real 2.0.
const unitedMovements = [
  movement("2024-12-01T12:00:00Z", "Entrada", 10),
  movement("2025-03-10T00:00:00Z", "Consumo", 1, "united"),
  movement("2025-03-10T00:00:00Z", "Consumo", 1.5, "united"),
  movement("2025-03-10T00:00:00Z", "Saldo", 0.5, "united"),
];
assert.deepEqual(getMovementsByType(unitedMovements, 2025, new Map()), [
  { type: "Consumo", quantidade: 2, litros: 2 },
  { type: "Saldo", quantidade: 1, litros: 0.5 },
]);
const unitedEvolution = getStockEvolution(unitedMovements, 2025, 8, new Map(), 2026);
assert.deepEqual(unitedEvolution.slice(1, 3).map(({ entrada, consumo, saldo }) => ({ entrada, consumo, saldo })), [
  { entrada: 0, consumo: 0, saldo: 10 },
  { entrada: 0, consumo: 2, saldo: 8 },
]);

// Sessão de 01/01 grava consumo à meia-noite UTC: deve contar em janeiro do
// próprio ano, não em dezembro do anterior (Fortaleza é UTC-3).
const newYearMovements = [
  movement("2025-12-01T12:00:00Z", "Entrada", 10),
  movement("2026-01-01T00:00:00Z", "Consumo", 2, "ny"),
];
assert.deepEqual(getMovementsByType(newYearMovements, 2025, new Map()), [
  { type: "Entrada", quantidade: 1, litros: 10 },
]);
assert.deepEqual(getMovementsByType(newYearMovements, 2026, new Map([["ny", 2]])), [
  { type: "Consumo", quantidade: 1, litros: 2 },
]);
assert.deepEqual(getStockEvolution(newYearMovements, 2026, 8, new Map([["ny", 2]]), 2027)
  .slice(0, 2).map(({ month, consumo, saldo }) => ({ month, consumo, saldo })), [
  { month: "jan", consumo: 2, saldo: 8 },
  { month: "fev", consumo: 0, saldo: 8 },
]);

// Sessão excluída: consumo original e estorno não entram nos relatórios.
const deletedMovements = [
  movement("2025-12-01T12:00:00Z", "Entrada", 10),
  { ...movement("2026-02-10T00:00:00Z", "Consumo", 3), session_deleted: true },
  { ...movement("2026-03-05T15:00:00Z", "Ajuste", -3), session_deleted: true },
];
assert.deepEqual(getMovementsByType(deletedMovements, 2026, new Map()), []);
assert.deepEqual(getStockEvolution(deletedMovements, 2026, 10, new Map(), 2027), []);
console.log("Relatórios de movimentação e evolução de estoque: OK");
