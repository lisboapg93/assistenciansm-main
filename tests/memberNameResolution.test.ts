import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findMemberByName, getMemberDisplayNameForValue } from '../src/lib/memberDisplay';
import { getMembersWithoutParticipation } from '../src/lib/memberParticipation';

// Sessão registrada quando João ainda não tinha grau; depois virou Conselho.
const joao = { name: 'João Silva', grau: 'Corpo do Conselho', is_socio_nucleo: true };

test('nome sem título casa com o único membro de grau com título', () => {
  assert.equal(findMemberByName([joao], 'Joao  Silva'), joao);
  assert.equal(getMemberDisplayNameForValue('João Silva', [joao]), 'C. João Silva');
  const result = getMembersWithoutParticipation([joao], [{ explanador: 'João Silva', leitor: 'João Silva' }]);
  assert.deepEqual(result, { naoExplanaram: [], naoLeram: [] });
});

test('membro exato sem título tem prioridade e ambiguidade não resolve', () => {
  const homonimo = { name: 'João Silva', grau: null, is_socio_nucleo: false };
  assert.equal(findMemberByName([joao, homonimo], 'João Silva'), homonimo);
  const mestre = { name: 'João Silva', grau: 'Quadro de Mestre', is_socio_nucleo: false };
  assert.equal(findMemberByName([joao, mestre], 'João Silva'), undefined);
  assert.equal(findMemberByName([joao, mestre], 'M. João Silva'), mestre);
  // Título antigo (era mestre, hoje não) casa com o único membro de mesmo nome base.
  assert.equal(findMemberByName([{ name: 'Ana', grau: null }], 'M. Ana')?.name, 'Ana');
  assert.equal(findMemberByName([joao], 'M. João Silva'), joao);
  assert.equal(findMemberByName([joao, homonimo], 'M. João Silva'), undefined);
});
