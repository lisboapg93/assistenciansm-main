export interface MemberDisplayData {
  name: string;
  grau: string | null;
}

// Acentos são ignorados na comparação, alinhado com o índice único
// accent-insensitive do banco (person_name_key) — texto livre digitado em
// sessões (explanador/leitor/dirigente) nem sempre reproduz os acentos do
// cadastro do membro.
export const normalizeName = (name: string) =>
  name
    .trim()
    .replace(/\s+/g, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR");

// O título faz parte da identidade exibida: João e M. João podem ser
// pessoas diferentes, mas Mestre João e M. João são a mesma identificação.
export function getMemberIdentityKey(name: string) {
  return normalizeName(name)
    .replace(/^(mestre|mestra)\s+/, "m. ")
    .replace(/^(conselheiro|conselheira)\s+/, "c. ")
    .replace(/^([mc])\.\s*/, "$1. ");
}

export const MEMBER_GRAU_OPTIONS = [
  "Quadro de Mestre",
  "Corpo do Conselho",
  "Corpo Instrutivo",
  "Quadro de Sócios",
] as const;

export type MemberGrau = typeof MEMBER_GRAU_OPTIONS[number];

export function isMemberGrau(value: string | null | undefined): value is MemberGrau {
  return (MEMBER_GRAU_OPTIONS as readonly string[]).includes(value ?? "");
}

const GRAU_QUADRO_DE_MESTRE: MemberGrau = "Quadro de Mestre";
const GRAU_CORPO_DO_CONSELHO: MemberGrau = "Corpo do Conselho";

function removeDisplayPrefix(name: string, grau: string | null) {
  if (grau === GRAU_QUADRO_DE_MESTRE) {
    return name.replace(/^(?:(?:mestre|mestra)\s+|m\.\s*)/i, "");
  }
  return name.replace(/^(?:(?:conselheiro|conselheira)\s+|c\.\s*)/i, "");
}

export function usesDegreePrefix(grau: string | null) {
  return grau === GRAU_QUADRO_DE_MESTRE || grau === GRAU_CORPO_DO_CONSELHO;
}

export function getMemberDisplayName(member: MemberDisplayData) {
  if (!usesDegreePrefix(member.grau)) return member.name;

  const prefix = member.grau === GRAU_QUADRO_DE_MESTRE ? "M." : "C.";
  const name = removeDisplayPrefix(member.name, member.grau);

  return `${prefix} ${name}`.trim();
}

export function isMemberName(member: MemberDisplayData, name: string) {
  return getMemberIdentityKey(getMemberDisplayName(member)) === getMemberIdentityKey(name);
}

const TITLE_KEY_PREFIX = /^[mc]\. /;

/**
 * Membro correspondente a um nome gravado em sessão ou lote. Casa primeiro
 * pela identificação exibida completa (título incluído). Um nome sem título
 * ("João Silva") também casa com um único membro com o mesmo nome base: a sessão guarda o nome do dia em que foi
 * registrada, e o grau costuma ser completado depois. Pelo mesmo motivo, um
 * título antigo ("M. João" de quando era mestre) casa com o único membro de
 * mesmo nome base, qualquer que seja o grau atual. Se houver mais de um
 * candidato, nenhum é escolhido. Mesma regra de find_member_display_name.
 */
export function findMemberByName<T extends MemberDisplayData>(
  members: T[] | undefined,
  name: string,
): T | undefined {
  if (!members?.length || !name.trim()) return undefined;

  const exact = members.find((member) => isMemberName(member, name));
  if (exact) return exact;

  const baseKey = getMemberIdentityKey(name).replace(TITLE_KEY_PREFIX, "");
  const candidates = members.filter((member) =>
    getMemberIdentityKey(getMemberDisplayName(member)).replace(TITLE_KEY_PREFIX, "") === baseKey,
  );
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function getMemberDisplayNameForValue(
  name: string,
  members: MemberDisplayData[] | undefined,
) {
  const member = findMemberByName(members, name);
  return member ? getMemberDisplayName(member) : name;
}

/**
 * Procura outro membro com a mesma identificação exibida (nome + título do
 * grau), ignorando o próprio registro em edição.
 */
export function findMemberWithSameIdentity<T extends MemberDisplayData & { id: string }>(
  members: T[] | undefined,
  candidate: MemberDisplayData,
  ignoredId?: string,
): T | undefined {
  const candidateKey = getMemberIdentityKey(getMemberDisplayName(candidate));
  return members?.find((member) =>
    member.id !== ignoredId
    && getMemberIdentityKey(getMemberDisplayName(member)) === candidateKey,
  );
}

/** Busca pelo nome cadastrado ou exibido, ignorando acentos e caixa. */
export function filterMembersBySearch<T extends MemberDisplayData>(
  members: T[] | undefined,
  search: string,
): T[] | undefined {
  const normalizedSearch = normalizeName(search);
  if (!normalizedSearch) return members;

  return members?.filter((member) =>
    normalizeName(member.name).includes(normalizedSearch)
    || normalizeName(getMemberDisplayName(member)).includes(normalizedSearch),
  );
}
