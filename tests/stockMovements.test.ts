import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getMovementCalendarDate, getMovementsWithBalance } from '../src/lib/stockMovements';
import type { StockMovement } from '../src/types/database';

const movement = (overrides: Partial<StockMovement>): StockMovement => ({
  id: overrides.type ?? 'x', date: '', type: 'Entrada', quantity: 0,
  vegetal_id: 'lote', session_id: null, details: null, created_at: '', ...overrides,
});

// Lote cadastrado às 10h e consumido em sessão do mesmo dia: o consumo leva
// meia-noite UTC (antes da entrada), mas foi aplicado depois dela.
test('saldo após movimentação segue a ordem de gravação, não a data da sessão', () => {
  const rows = getMovementsWithBalance([
    movement({ id: 'entrada', type: 'Entrada', quantity: 10, date: '2026-03-10T13:00:00Z', created_at: '2026-03-10T13:00:00Z' }),
    movement({ id: 'consumo', type: 'Consumo', quantity: 2, session_id: 's', date: '2026-03-10T00:00:00Z', created_at: '2026-03-10T20:00:00Z' }),
  ], 8);
  assert.deepEqual(rows.map(({ id, balance }) => [id, balance]), [['consumo', 8], ['entrada', 10]]);
});

test('consumo de sessão usa o dia da sessão; demais movimentações, o dia em Fortaleza', () => {
  assert.equal(getMovementCalendarDate(movement({ type: 'Consumo', date: '2026-01-01T00:00:00Z' })), '2026-01-01');
  assert.equal(getMovementCalendarDate(movement({ type: 'Saldo', date: '2026-01-01T00:00:00+00:00' })), '2026-01-01');
  assert.equal(getMovementCalendarDate(movement({ type: 'Entrada', date: '2026-01-01T00:00:00Z' })), '2025-12-31');
  assert.equal(getMovementCalendarDate(movement({ type: 'Consumo', date: '2026-01-01T02:00:00Z' })), '2025-12-31');
});
