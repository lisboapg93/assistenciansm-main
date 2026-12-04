import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getMemberDeletionImpacts,
  getMemberEditImpacts,
  getSessionEditImpacts,
  getStockChangeImpacts,
} from '../src/lib/changeImpact';

const joao = { id: '1', name: 'João', grau: 'Quadro de Mestre', is_socio_nucleo: true };
const ana = { id: '2', name: 'Ana', grau: 'Corpo Instrutivo', is_socio_nucleo: false };
const members = [joao, ana];
const session = (overrides = {}) => ({
  date: '2026-03-10T00:00:00+00:00', type: 'Primeira Escala', dirigente: 'Ana',
  explanador: null, leitor: null, mestre_assistente: 'M. João', observation: null, ...overrides,
});

test('edição sem consequência não gera aviso', () => {
  assert.deepEqual(getMemberEditImpacts(joao, { ...joao, name: 'João' }, members, [session()]), []);
  assert.deepEqual(getMemberEditImpacts(ana, { ...ana, is_socio_nucleo: true }, members, [session()]), []);
});

test('troca de grau avisa nome exibido e perdas de elegibilidade, mantendo o vínculo histórico', () => {
  const impacts = getMemberEditImpacts(joao, { ...joao, grau: 'Corpo do Conselho' }, members, [session(), session()]);
  assert.match(impacts[0], /"C\. João" \(hoje "M\. João"\)/);
  assert.ok(!impacts.some((impact) => /deixarão de ser vinculadas|bloqueada/.test(impact)));
  assert.ok(impacts.some((impact) => /opção de Mestre Assistente/.test(impact)));
  assert.ok(impacts.some((impact) => /dirigente em sessões: .*Instrutiva/.test(impact)));
});

test('homônimo faz sessões com o título antigo perderem o vínculo', () => {
  const homonimo = { id: '9', name: 'João', grau: null, is_socio_nucleo: false };
  const impacts = getMemberEditImpacts(joao, { ...joao, grau: 'Corpo do Conselho' }, [...members, homonimo], [session()]);
  assert.ok(impacts.some((impact) => /1 sessão registrada.*deixará de ser vinculada/.test(impact)));
});

test('desmarcar sócio do núcleo só tira da lista de Mestre Assistente', () => {
  const impacts = getMemberEditImpacts(joao, { ...joao, is_socio_nucleo: false }, members, [session()]);
  assert.equal(impacts.length, 1);
  assert.match(impacts[0], /opção de Mestre Assistente/);
});

test('ganhar título mantém o vínculo de sessões gravadas sem título', () => {
  const pedro = { id: '3', name: 'Pedro', grau: null, is_socio_nucleo: false };
  const impacts = getMemberEditImpacts(pedro, { ...pedro, grau: 'Corpo do Conselho' }, [pedro],
    [session({ dirigente: 'Pedro', mestre_assistente: null })]);
  assert.equal(impacts.length, 1);
  assert.match(impacts[0], /"C\. Pedro"/);
});

test('excluir membro avisa sessões que citam o nome', () => {
  const impacts = getMemberDeletionImpacts(joao, members, [session(), session({ mestre_assistente: null })]);
  assert.deepEqual(impacts.length, 1);
  assert.match(impacts[0], /1 sessão cita "M\. João"/);
  assert.deepEqual(getMemberDeletionImpacts(ana, members, [session({ dirigente: 'Outro' })]), []);
});

test('edição de sessão avisa mudança de mês do consumo, tipo e lote de saldo', () => {
  const original = { date: '2026-03-31T00:00:00+00:00', type: 'Extra', consumption: { total_consumed: 2, is_united: true, sources: [] } };
  assert.deepEqual(getSessionEditImpacts(original, { date: '2026-03-30', type: 'Extra' }), [
    'O lote de saldo gerado por esta sessão (se mantiver o nome automático) passará a se chamar "Saldo 2026-03-30 - Extra".',
  ]);
  const impacts = getSessionEditImpacts(original, { date: '2026-04-01', type: 'Instrutiva' });
  assert.equal(impacts.length, 3);
  assert.match(impacts[0], /de 03\/2026 para 04\/2026/);
  assert.match(impacts[1], /"Instrutiva" em vez de "Extra"/);
  assert.deepEqual(getSessionEditImpacts({ ...original, consumption: { total_consumed: 0, is_united: false, sources: [] } },
    { date: '2026-03-31', type: 'Extra' }), []);
});

test('saída ou ajuste que zera o lote é avisado', () => {
  assert.deepEqual(getStockChangeImpacts('Saída', 'Lote A', 1.5, 1), []);
  assert.match(getStockChangeImpacts('Saída', 'Lote A', 1.5, 1.5)[0], /"Lote A" ficará zerado/);
  const adjust = getStockChangeImpacts('Ajuste', 'Lote A', 1.5, 0);
  assert.equal(adjust.length, 2);
  assert.match(adjust[1], /diminuirá 1\.50 L/);
  assert.match(getStockChangeImpacts('Ajuste', 'Lote A', 1.5, 2)[0], /aumentará/);
  assert.deepEqual(getStockChangeImpacts('Ajuste', 'Lote A', 1.5, 1.5), []);
});
