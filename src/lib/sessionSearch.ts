export const MAX_SESSION_SEARCH_LENGTH = 100;

export const SESSION_SEARCH_COLUMNS = [
  "dirigente",
  "explanador",
  "leitor",
  "mestre_assistente",
  "type",
  "observation",
] as const;

// `%`, `_` e `\` são curingas/escape do LIKE do PostgreSQL (escape padrão `\`):
// a busca deve encontrar o texto digitado literalmente.
const escapeLikePattern = (value: string) => value.replace(/[\\%_]/g, "\\$&");

// Valor entre aspas duplas no filtro `or=(...)` do PostgREST: vírgulas, pontos
// e parênteses ficam literais; só `\` e `"` precisam de escape.
const quotePostgrestValue = (value: string) => `"${value.replace(/[\\"]/g, "\\$&")}"`;

/**
 * Monta o filtro `or` do PostgREST para a busca do histórico, ou `null` quando
 * não há termo. Mantém pontuação (ex.: "M. João", nome exibido gravado pelo
 * trigger normalize_session_person_names) sem permitir que o texto altere a
 * estrutura do filtro.
 */
export function buildSessionSearchFilter(search: string | undefined | null): string | null {
  const term = (search ?? "").trim().slice(0, MAX_SESSION_SEARCH_LENGTH);
  if (!term) return null;

  const value = quotePostgrestValue(`*${escapeLikePattern(term)}*`);
  return SESSION_SEARCH_COLUMNS.map((column) => `${column}.ilike.${value}`).join(",");
}
