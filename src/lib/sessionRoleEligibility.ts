import { getMemberIdentityKey, isMemberName } from "@/lib/memberDisplay";
import type { MemberGrau } from "@/lib/memberDisplay";

export interface MemberRoleData {
  name: string;
  grau: string | null;
  /** Ausente conta como não sócio do núcleo. */
  is_socio_nucleo?: boolean;
}

export const MESTRE_ASSISTENTE_RULE_MESSAGE =
  "O mestre assistente deve ser um membro do Quadro de Mestre e sócio do núcleo.";



const GRAU_QUADRO_DE_MESTRE: MemberGrau = "Quadro de Mestre";
const GRAU_QUADRO_DE_SOCIOS: MemberGrau = "Quadro de Sócios";
const GRAUS_DIRIGENTE_ESCALA: readonly string[] = [
  GRAU_QUADRO_DE_MESTRE,
  "Corpo do Conselho",
  "Corpo Instrutivo",
] satisfies MemberGrau[];
const TIPOS_SESSAO_ESCALA = ["Primeira Escala", "Segunda Escala", "Escala Anual"];

// Mesma regra de validate_session_data (mestre assistente).
const isEligibleMestreAssistenteMember = (member: MemberRoleData | undefined) =>
  member?.grau === GRAU_QUADRO_DE_MESTRE && member.is_socio_nucleo === true;

const findMember = (members: MemberRoleData[], name: string) =>
  members.find((member) => isMemberName(member, name));

export interface SessionRoleAssignment {
  type: string;
  isTransmissaoAssistencia: boolean;
  dirigente: string;
  segundoDirigente?: string;
  explanador?: string | null;
  leitor?: string | null;
  mestreAssistente?: string | null;
}

export interface SessionRoleEligibilityChecks {
  dirigente: boolean;
  segundoDirigente: boolean;
  explanador: boolean;
  leitor: boolean;
  mestreAssistente: boolean;
}

export function getSessionRoleEligibilityChecks(
  current: SessionRoleAssignment,
  original: SessionRoleAssignment,
): SessionRoleEligibilityChecks {
  const contextChanged = current.type !== original.type
    || current.isTransmissaoAssistencia !== original.isTransmissaoAssistencia;
  const changed = (name: string | null | undefined, previous: string | null | undefined) =>
    getMemberIdentityKey(name || "") !== getMemberIdentityKey(previous || "");

  return {
    dirigente: contextChanged || changed(current.dirigente, original.dirigente),
    segundoDirigente: contextChanged || changed(current.segundoDirigente, original.segundoDirigente),
    explanador: changed(current.explanador, original.explanador),
    leitor: changed(current.leitor, original.leitor),
    // Regra do mestre assistente vale em toda edição, inclusive de sessão antiga.
    mestreAssistente: true,
  };
}

export function getEligibleDirigentes<T extends MemberRoleData>(
  type: string,
  members: T[],
  onlyQuadroDeMestre = false,
): T[] {
  if (onlyQuadroDeMestre) {
    return members.filter((member) => member.grau === GRAU_QUADRO_DE_MESTRE);
  }

  if (TIPOS_SESSAO_ESCALA.includes(type)) {
    return members.filter((member) => GRAUS_DIRIGENTE_ESCALA.includes(member.grau || ""));
  }

  if (type === "Quadro de Mestres") {
    return members.filter((member) => !!member.grau);
  }

  if (type === "Extra") {
    return members.filter((member) => !!member.grau && member.grau !== GRAU_QUADRO_DE_SOCIOS);
  }

  return members.filter((member) => member.grau === GRAU_QUADRO_DE_MESTRE);
}

const isEligibleExplanadorGrau = (grau: string | null) => !!grau && grau !== GRAU_QUADRO_DE_SOCIOS;

export function getEligibleExplanadores<T extends MemberRoleData>(members: T[]): T[] {
  return members.filter((member) => isEligibleExplanadorGrau(member.grau));
}

export function getEligibleMestresAssistentes<T extends MemberRoleData>(members: T[]): T[] {
  return members.filter(isEligibleMestreAssistenteMember);
}

export function getDirigenteRuleDescription(type: string, onlyQuadroDeMestre = false) {
  if (onlyQuadroDeMestre) {
    return "Apenas membros do Quadro de Mestres.";
  }

  if (TIPOS_SESSAO_ESCALA.includes(type)) {
    return "Apenas Quadro de Mestres, Corpo do Conselho e Corpo Instrutivo.";
  }

  if (type === "Quadro de Mestres") {
    return "Todos os membros com grau definido.";
  }

  if (type === "Extra") {
    return "Todos com grau definido, exceto Quadro de Sócios.";
  }

  return "Apenas membros do Quadro de Mestres.";
}

export function isEligibleDirigente(
  type: string,
  name: string,
  members: MemberRoleData[],
  onlyQuadroDeMestre = false,
) {
  if (!name.trim()) return true;

  return getEligibleDirigentes(type, members, onlyQuadroDeMestre)
    .some((member) => isMemberName(member, name));
}

export function isEligibleMestreAssistente(name: string, members: MemberRoleData[]) {
  if (!name.trim()) return true;

  return isEligibleMestreAssistenteMember(findMember(members, name));
}

export function isEligibleExplanador(name: string, members: MemberRoleData[]) {
  if (!name.trim()) return true;

  const member = findMember(members, name);
  return !!member && isEligibleExplanadorGrau(member.grau);
}

export function getSessionRoleValidationError({
  type,
  dirigente,
  segundoDirigente,
  explanador,
  leitor,
  mestreAssistente,
  onlyQuadroDeMestre,
  validateEligibility,
  members,
}: {
  type: string;
  dirigente: string;
  segundoDirigente?: string;
  explanador?: string;
  leitor?: string;
  mestreAssistente?: string;
  onlyQuadroDeMestre?: boolean;
  validateEligibility?: Partial<SessionRoleEligibilityChecks>;
  members: MemberRoleData[];
}) {
  const sessionRoles = [
    ["dirigente", dirigente],
    ["segundo dirigente", segundoDirigente],
    ["explanador", explanador],
    ["leitor", leitor],
  ] as const;

  // Só as funções da lista entram na duplicidade; o mestre assistente, revalidado
  // em toda edição, não obriga a revisar duplicidades históricas.
  const shouldCheckDuplicates = !validateEligibility
    || Boolean(validateEligibility.dirigente || validateEligibility.segundoDirigente
      || validateEligibility.explanador || validateEligibility.leitor);

  if (shouldCheckDuplicates) {
    for (let index = 0; index < sessionRoles.length; index += 1) {
      const [role, name] = sessionRoles[index];
      if (!name?.trim()) continue;

      const duplicatedRole = sessionRoles
        .slice(index + 1)
        .find(([, otherName]) => otherName?.trim()
          && getMemberIdentityKey(otherName) === getMemberIdentityKey(name));

      if (duplicatedRole) {
        return `A mesma pessoa não pode ser ${role} e ${duplicatedRole[0]} na mesma sessão.`;
      }
    }
  }

  for (const [role, name, shouldValidate] of [
    ["dirigente", dirigente, validateEligibility?.dirigente ?? true],
    ["segundo dirigente", segundoDirigente, validateEligibility?.segundoDirigente ?? true],
  ] as const) {
    if (!name?.trim()) continue;

    if (shouldValidate && !isEligibleDirigente(type, name, members, onlyQuadroDeMestre)) {
      return `O ${role} deve ser um membro elegível para este tipo de sessão.`;
    }
  }

  if ((validateEligibility?.explanador ?? true)
    && explanador?.trim() && !isEligibleExplanador(explanador, members)) {
    return "O explanador deve ser um membro cadastrado e não pode ser do Quadro de Sócios.";
  }

  // Na edição (checagem explícita) a falta do nome também falha: o banco
  // revalida o mestre assistente sempre, inclusive em sessões antigas sem ele.
  // No cadastro, campo vazio é tratado pela validação de obrigatórios.
  const missingMestreAssistente = !mestreAssistente?.trim();
  if ((validateEligibility?.mestreAssistente ?? true)
    && (missingMestreAssistente
      ? validateEligibility?.mestreAssistente === true
      : !isEligibleMestreAssistente(mestreAssistente, members))) {
    return MESTRE_ASSISTENTE_RULE_MESSAGE;
  }

  return null;
}
