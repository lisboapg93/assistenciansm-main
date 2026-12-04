import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as details from '../src/lib/auditData';

test('ignora campos técnicos e objetos equivalentes na comparação de atividades', () => {
  assert.equal(typeof details.getAuditChanges, 'function');
  const previous = { id: '1', updated_at: 'antes', participants: { mestres: 1, socios: 2 }, name: 'Antigo' };
  const current = { id: '1', updated_at: 'depois', participants: { socios: 2, mestres: 1 }, name: 'Novo' };
  assert.deepEqual(details.getAuditChanges(previous, current), [{ field: 'name', oldValue: 'Antigo', newValue: 'Novo' }]);
});

test('contexto mostra os campos que identificam o registro alterado', () => {
  const previous = { id: '1', type: 'Consumo', quantity: 2, date: '2026-03-10T00:00:00+00:00', details: 'Sessão X', session_deleted: false, vegetal_id: null };
  const current = { ...previous, session_deleted: true };
  assert.deepEqual(details.getAuditRecordContext(previous, current), {
    type: 'Consumo', date: '2026-03-10T00:00:00+00:00', quantity: 2, details: 'Sessão X',
  });
  assert.deepEqual(details.getAuditRecordContext({ name: 'A' }, { name: 'B' }), {});
});
