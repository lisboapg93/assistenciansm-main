import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEligibleDirigentes, isEligibleDirigente } from '../src/lib/sessionRoleEligibility';

const members = [
  { name: 'Mestre', grau: 'Quadro de Mestre', is_socio_nucleo: true },
  { name: 'Socio', grau: 'Quadro de Sócios' },
  { name: 'Sem Grau', grau: null },
];

// O banco exige grau definido para dirigir sessões "Quadro de Mestres" e "Extra"
// (validate_session_roles); o cliente deve seguir a mesma regra.
test('dirigente sem grau não é elegível em Quadro de Mestres', () => {
  const names = getEligibleDirigentes('Quadro de Mestres', members).map((m) => m.name);
  assert.deepEqual(names, ['Mestre', 'Socio']);
  assert.equal(isEligibleDirigente('Quadro de Mestres', 'Sem Grau', members), false);
});

test('dirigente sem grau não é elegível em Extra', () => {
  const names = getEligibleDirigentes('Extra', members).map((m) => m.name);
  assert.deepEqual(names, ['Mestre']);
  assert.equal(isEligibleDirigente('Extra', 'Sem Grau', members), false);
});
