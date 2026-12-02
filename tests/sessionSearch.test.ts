import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSessionSearchFilter, SESSION_SEARCH_COLUMNS } from '../src/lib/sessionSearch';

// Parser mínimo da gramática do PostgREST para `or=(...)`: condições separadas
// por vírgula; valores entre aspas aceitam `\x` como escape de qualquer caractere.
function parseOrFilter(filter: string) {
  const conditions: { column: string; operator: string; value: string }[] = [];
  let index = 0;
  while (index < filter.length) {
    const head = /^([a-z_]+)\.([a-z]+)\./.exec(filter.slice(index));
    assert.ok(head, `condição inválida em ${filter.slice(index)}`);
    index += head[0].length;
    assert.equal(filter[index], '"', 'valor precisa estar entre aspas');
    index += 1;
    let value = '';
    while (filter[index] !== '"') {
      assert.ok(index < filter.length, 'aspas não fechadas');
      if (filter[index] === '\\') index += 1;
      value += filter[index];
      index += 1;
    }
    index += 1;
    conditions.push({ column: head[1], operator: head[2], value });
    if (index < filter.length) {
      assert.equal(filter[index], ',');
      index += 1;
    }
  }
  return conditions;
}

// Converte o padrão ILIKE (após `*` -> `%`) em regex, como o PostgreSQL com escape `\`.
function likeMatches(pattern: string, text: string) {
  let source = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === '\\') source += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    else if (char === '*' || char === '%') source += '.*';
    else if (char === '_') source += '.';
    else source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`, 'i').test(text);
}

test('busca vazia não gera filtro', () => {
  assert.equal(buildSessionSearchFilter(''), null);
  assert.equal(buildSessionSearchFilter('   '), null);
  assert.equal(buildSessionSearchFilter(undefined), null);
});

test('nome exibido com ponto encontra o registro gravado pelo trigger', () => {
  const conditions = parseOrFilter(buildSessionSearchFilter(' M. João ')!);
  assert.deepEqual(conditions.map((c) => c.column), [...SESSION_SEARCH_COLUMNS]);
  for (const condition of conditions) {
    assert.equal(condition.operator, 'ilike');
    assert.ok(likeMatches(condition.value, 'M. João Silva'));
    assert.ok(!likeMatches(condition.value, 'João Silva'));
  }
});

test('vírgulas, parênteses, aspas e barras não quebram a estrutura do filtro', () => {
  const term = 'a,b).or(type.eq.x "q" \\ fim';
  const conditions = parseOrFilter(buildSessionSearchFilter(term)!);
  assert.equal(conditions.length, SESSION_SEARCH_COLUMNS.length);
  for (const condition of conditions) {
    assert.ok(likeMatches(condition.value, `antes ${term} depois`));
    assert.ok(!likeMatches(condition.value, 'outra coisa'));
  }
});

test('curingas do LIKE digitados são literais', () => {
  const [condition] = parseOrFilter(buildSessionSearchFilter('50%_x')!);
  assert.ok(likeMatches(condition.value, 'obs 50%_x fim'));
  assert.ok(!likeMatches(condition.value, 'obs 50 abc x fim'));
});

test('termo é limitado a 100 caracteres', () => {
  const [condition] = parseOrFilter(buildSessionSearchFilter('a'.repeat(150))!);
  assert.equal(condition.value, `*${'a'.repeat(100)}*`);
});
