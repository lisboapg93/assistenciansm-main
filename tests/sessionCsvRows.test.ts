import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSessionCsvRows, validateSessionCsvRow } from '../src/lib/sessionCsvValidation';
import { parseSessionCsvText } from '../src/lib/sessionCsvImport';

const lot = { id: '11111111-1111-1111-1111-111111111111', name: 'Lote A', quantity: 5 };
const members = [
  { name: 'João', grau: 'Quadro de Mestre', is_socio_nucleo: true },
  { name: 'Maria', grau: 'Quadro de Mestre', is_socio_nucleo: true },
];
const row = {
  data: '15/01/2025', tipo: 'Extra', dirigente: 'M. João', mestre_assistente: 'M. Maria',
  registrado_por: 'Maria', mestres: '1', consumo_total: '3',
  fontes_vegetal: `${lot.id}:3`,
};

test('desconta o saldo do lote entre linhas do mesmo arquivo', () => {
  const [first, second] = validateSessionCsvRows([
    { values: row, rowNumber: 2 },
    { values: { ...row, data: '16/01/2025' }, rowNumber: 3 },
  ], members, [lot]);
  assert.equal(first.isValid, true);
  assert.equal(first.rowNumber, 2);
  assert.equal(second.isValid, false);
  assert.equal(second.rowNumber, 3);
  assert.ok(second.errors.some((error) => /Saldo insuficiente no lote Lote A/.test(error)), second.errors.join('; '));
});

test('linhas inválidas não consomem saldo do lote', () => {
  const [first, second] = validateSessionCsvRows([
    { values: { ...row, data: 'inválida' }, rowNumber: 2 },
    { values: row, rowNumber: 3 },
  ], members, [lot]);
  assert.equal(first.isValid, false);
  assert.equal(second.isValid, true);
});

test('sem união desconta o consumo total do lote', () => {
  const nonUnited = { ...row, consumo_total: '2', fontes_vegetal: lot.id };
  const results = validateSessionCsvRows([
    { values: nonUnited, rowNumber: 2 },
    { values: { ...nonUnited, data: '16/01/2025' }, rowNumber: 3 },
    { values: { ...nonUnited, data: '17/01/2025' }, rowNumber: 4 },
  ], members, [lot]);
  assert.deepEqual(results.map((result) => result.isValid), [true, true, false]);
});

test('sinaliza sessão duplicada no mesmo arquivo', () => {
  const small = { ...row, consumo_total: '1', fontes_vegetal: `${lot.id}:1` };
  const [first, second] = validateSessionCsvRows([
    { values: small, rowNumber: 2 },
    { values: { ...small, dirigente: ' m. joão ' }, rowNumber: 5 },
  ], members, [lot]);
  assert.equal(first.isValid, true);
  assert.equal(second.isValid, false);
  assert.ok(second.errors.some((error) => /duplicada.*linha 2/i.test(error)), second.errors.join('; '));
});

test('duplicidade usa a identificação normalizada pelo banco (título, acentos e espaços Unicode)', () => {
  const small = { ...row, consumo_total: '1', fontes_vegetal: `${lot.id}:1` };
  for (const dirigente of ['Mestre Joao', 'M.\u202FJOÃO', 'm.\u00A0\u2003joão', 'M. Jo\u0061\u0303o']) {
    const [first, second] = validateSessionCsvRows([
      { values: small, rowNumber: 2 },
      { values: { ...small, dirigente }, rowNumber: 3 },
    ], members, [lot]);
    assert.equal(first.isValid, true);
    assert.equal(second.isValid, false, `${JSON.stringify(dirigente)} deveria ser duplicada`);
    assert.ok(second.errors.some((error) => /duplicada.*linha 2/i.test(error)), second.errors.join('; '));
  }
});

test('nomes de membros diferentes não são duplicidade', () => {
  const small = { ...row, consumo_total: '1', fontes_vegetal: `${lot.id}:1` };
  const [first, second] = validateSessionCsvRows([
    { values: small, rowNumber: 2 },
    { values: { ...small, dirigente: 'M. Maria', mestre_assistente: 'M. João' }, rowNumber: 3 },
  ], members, [lot]);
  assert.equal(first.isValid, true);
  assert.equal(second.isValid, true, second.errors.join('; '));
});

test('observação com prefixo de transmissão sem transmissão é rejeitada', () => {
  const result = validateSessionCsvRow(
    { ...row, observacao: '[Transmissão da Assistência - 2º Dirigente: Maria]' }, members, [lot],
  );
  assert.equal(result.isValid, false);
  assert.ok(result.errors.some((error) => /Transmissão da Assistência/.test(error)));
});

const header = 'data;tipo;dirigente;mestre_assistente;registrado_por;consumo_total;fontes_vegetal';
const dataLine = `15/01/2025;Extra;M. João;M. Maria;Maria;1;${lot.id}:1`;

test('número da linha considera sep= e linhas em branco', () => {
  const text = ['sep=;', header, '', dataLine, '   ', '', dataLine, ''].join('\r\n');
  const result = parseSessionCsvText(text);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.rows.map((parsed) => parsed.rowNumber), [4, 7]);
});

test('número da linha considera campos com quebra de linha e linhas em branco iniciais', () => {
  const multiline = `15/01/2025;Extra;M. João;M. Maria;Maria;1;${lot.id}:1;"linha 1\nlinha 2"`;
  const text = ['', header + ';observacao', multiline, dataLine + ';ok'].join('\n');
  const result = parseSessionCsvText(text);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.rows.map((parsed) => parsed.rowNumber), [3, 5]);
});

test('erro de leitura informa a linha física do arquivo', () => {
  const text = ['sep=;', header, '', `${dataLine};"sem fim`].join('\n');
  const result = parseSessionCsvText(text);
  assert.ok(result.error);
  assert.ok(result.parseErrors.some((error) => error.startsWith('linha 4:')), result.parseErrors.join('; '));
});

// Aspas sem fechamento engolem o resto do arquivo; o erro aponta a linha onde
// o campo começa, não uma linha anterior.
test('erro de aspas sem fechamento aponta a linha do campo', () => {
  const result = parseSessionCsvText('data,tipo,observacao\n\n01/01/2025,Extra,"aberta\n02/01/2025,Extra,x\n');
  assert.deepEqual(result.parseErrors, ['linha 3: Quoted field unterminated']);
});
