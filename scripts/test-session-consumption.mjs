import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  entryPoints: [fileURLToPath(new URL("../src/lib/sessionConsumptionValidation.ts", import.meta.url))],
  bundle: true, write: false, format: "cjs", platform: "node",
  tsconfig: fileURLToPath(new URL("../tsconfig.app.json", import.meta.url)),
});
const module = { exports: {} };
new Function("module", "exports", outputFiles[0].text)(module, module.exports);
const { getConsumptionAvailability, getConsumptionValidationError } = module.exports;
const source = { vegetal_id: "a", vegetal_name: "A", amount_available: 2 };
const valid = { sources: [source], isUnited: false, totalConsumed: 1, totalAvailable: 2, hasSourceQuantityMismatch: false };
assert.equal(getConsumptionValidationError(valid, "submit"), null);
assert.equal(getConsumptionValidationError({ ...valid, sources: [] }, "submit"), "Selecione pelo menos um vegetal");
assert.equal(getConsumptionValidationError({ ...valid, sources: [source, source] }, "step"), "Sem união, selecione apenas um lote.");
assert.match(getConsumptionValidationError({ ...valid, totalConsumed: 2.01 }, "submit"), /maior/);
assert.match(getConsumptionValidationError({ ...valid, totalConsumed: 0 }, "step"), /positivo/);
// Sem união a quantidade da fonte é só o saldo capturado: não gera divergência.
assert.equal(getConsumptionValidationError({ ...valid, hasSourceQuantityMismatch: true }, "step"), null);
// Em união a quantidade é digitada: acima do saldo não significa saldo alterado.
const united = { ...valid, isUnited: true, hasSourceQuantityMismatch: true };
assert.match(getConsumptionValidationError(united, "step"), /maior que o saldo/);
assert.doesNotMatch(getConsumptionValidationError(united, "submit"), /mudou de saldo/);
assert.match(getConsumptionValidationError(united, "submit"), /maior que o saldo/);
assert.match(getConsumptionValidationError({ ...united, sources: [{ ...source, amount_available: 1.234 }], hasSourceQuantityMismatch: false }, "submit"), /quantidades positivas/);
assert.match(getConsumptionValidationError({ ...united, sources: [{ ...source, amount_available: 1.234 }], hasSourceQuantityMismatch: false }, "step"), /quantidades positivas/);

// Sem união, vale o saldo atual do lote (refetch depois da seleção).
const stale = [{ ...source, amount_available: 2 }];
const lowered = getConsumptionAvailability(stale, [{ id: "a", quantity: 1.5 }], false);
assert.deepEqual(lowered, { totalAvailable: 1.5, hasSourceQuantityMismatch: false });
assert.equal(getConsumptionValidationError({ ...valid, totalConsumed: 1, ...lowered }, "submit"), null,
  "Saldo menor que o capturado, mas suficiente, não bloqueia");
assert.match(getConsumptionValidationError({ ...valid, totalConsumed: 1.6, ...lowered }, "submit"), /maior/);
const raised = getConsumptionAvailability(stale, [{ id: "a", quantity: 5 }], false);
assert.deepEqual(raised, { totalAvailable: 5, hasSourceQuantityMismatch: false });
assert.equal(getConsumptionValidationError({ ...valid, totalConsumed: 4, ...raised }, "submit"), null,
  "Saldo maior que o capturado libera o consumo");
assert.equal(getConsumptionAvailability(stale, [], false).totalAvailable, 0, "Lote que sumiu não tem saldo");
// Em união continua limitado ao digitado e sinaliza divergência.
assert.deepEqual(getConsumptionAvailability(stale, [{ id: "a", quantity: 5 }], true), { totalAvailable: 2, hasSourceQuantityMismatch: false });
assert.deepEqual(getConsumptionAvailability(stale, [{ id: "a", quantity: 1.5 }], true), { totalAvailable: 1.5, hasSourceQuantityMismatch: true });
console.log("Validação de consumo da sessão: OK");
