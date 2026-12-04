import { findMemberByName, getMemberDisplayName } from "@/lib/memberDisplay";
import { parseTransmissionObservation } from "@/lib/sessionData";
import {
  getEligibleDirigentes,
  getEligibleExplanadores,
  getEligibleMestresAssistentes,
  isEligibleMestreAssistente,
  type MemberRoleData,
} from "@/lib/sessionRoleEligibility";
import { formatLiters } from "@/lib/stockQuantity";
import { SESSION_TYPES, type Session } from "@/types/database";
import type { ManualStockOperation } from "@/lib/stockMovements";

/**
 * Consequências de uma alteração ainda não salva, mostradas ao usuário antes
 * de confirmar. Lista vazia: nada a avisar, salva direto.
 */
export type ChangeImpacts = string[];

export interface ImpactMember extends MemberRoleData {
  id: string;
  is_socio_nucleo: boolean;
}

export type ImpactSession = Pick<
  Session,
  "date" | "type" | "dirigente" | "explanador" | "leitor" | "mestre_assistente" | "observation"
>;

const plural = (count: number, singular: string, pluralForm: string) =>
  `${count} ${count === 1 ? singular : pluralForm}`;

function getSessionPersonNames(session: ImpactSession): string[] {
  const { segundoDirigente } = parseTransmissionObservation(session.observation || "");
  return [session.dirigente, segundoDirigente, session.explanador, session.leitor, session.mestre_assistente]
    .filter((name): name is string => !!name?.trim());
}

const resolvesTo = (members: ImpactMember[], name: string, id: string) =>
  findMemberByName(members, name)?.id === id;

function countLinkedSessions(sessions: ImpactSession[], members: ImpactMember[], id: string) {
  return sessions.filter((session) =>
    getSessionPersonNames(session).some((name) => resolvesTo(members, name, id))).length;
}

/** Sessões em que o membro é mestre assistente válido hoje e deixa de ser com `after`. */
function countBlockedMestreAssistenteSessions(
  sessions: ImpactSession[],
  before: ImpactMember[],
  after: ImpactMember[],
  id: string,
) {
  return sessions.filter(({ mestre_assistente: name }) =>
    !!name?.trim()
    && resolvesTo(before, name, id)
    && isEligibleMestreAssistente(name, before)
    && !isEligibleMestreAssistente(name, after)).length;
}

const blockedMestreAssistenteMessage = (count: number) =>
  `${plural(count, "sessão o tem", "sessões o têm")} como Mestre Assistente: a próxima edição `
  + `${count === 1 ? "dessa sessão será bloqueada" : "dessas sessões será bloqueada"} até trocar o Mestre Assistente.`;

/** Impactos de editar grau, nome ou "sócio do núcleo" de um membro. */
export function getMemberEditImpacts(
  original: ImpactMember,
  next: Pick<ImpactMember, "name" | "grau" | "is_socio_nucleo">,
  members: ImpactMember[],
  sessions: ImpactSession[],
): ChangeImpacts {
  const updated: ImpactMember = { ...original, ...next };
  const others = members.filter((member) => member.id !== original.id);
  const before = [...others, original];
  const after = [...others, updated];
  const impacts: ChangeImpacts = [];

  const previousName = getMemberDisplayName(original);
  const nextName = getMemberDisplayName(updated);
  if (previousName !== nextName) {
    impacts.push(`Passará a ser exibido como "${nextName}" (hoje "${previousName}").`);
  }

  const unlinked = sessions.filter((session) =>
    getSessionPersonNames(session).some((name) =>
      resolvesTo(before, name, original.id) && !resolvesTo(after, name, original.id))).length;
  if (unlinked > 0) {
    impacts.push(
      `${plural(unlinked, "sessão registrada", "sessões registradas")} com o nome "${previousName}" `
      + `${unlinked === 1 ? "deixará de ser vinculada" : "deixarão de ser vinculadas"} a este membro: `
      + "ele some das estatísticas de participação e da lista de quem não participou.",
    );
  }

  if (getEligibleMestresAssistentes([original]).length > 0 && getEligibleMestresAssistentes([updated]).length === 0) {
    impacts.push("Deixará de aparecer como opção de Mestre Assistente (exige Quadro de Mestre e sócio do núcleo).");
  }
  const blocked = countBlockedMestreAssistenteSessions(sessions, before, after, original.id);
  if (blocked > 0) impacts.push(blockedMestreAssistenteMessage(blocked));

  const lostTypes = SESSION_TYPES.filter((type) =>
    getEligibleDirigentes(type, [original]).length > 0 && getEligibleDirigentes(type, [updated]).length === 0);
  if (lostTypes.length > 0) {
    impacts.push(`Não poderá mais ser escolhido como dirigente em sessões: ${lostTypes.join(", ")}.`);
  }

  if (getEligibleExplanadores([original]).length > 0 && getEligibleExplanadores([updated]).length === 0) {
    impacts.push("Não poderá mais ser escolhido como explanador.");
  }

  return impacts;
}

/** Impactos de excluir um membro. */
export function getMemberDeletionImpacts(
  member: ImpactMember,
  members: ImpactMember[],
  sessions: ImpactSession[],
): ChangeImpacts {
  const after = members.filter((other) => other.id !== member.id);
  const impacts: ChangeImpacts = [];

  const linked = countLinkedSessions(sessions, members, member.id);
  if (linked > 0) {
    impacts.push(
      `${plural(linked, "sessão cita", "sessões citam")} "${getMemberDisplayName(member)}": o nome continua gravado, `
      + "mas sem vínculo com o cadastro e fora das estatísticas de participação.",
    );
  }

  const blocked = countBlockedMestreAssistenteSessions(sessions, members, after, member.id);
  if (blocked > 0) impacts.push(blockedMestreAssistenteMessage(blocked));

  return impacts;
}

const monthYear = (isoDate: string) => `${isoDate.slice(5, 7)}/${isoDate.slice(0, 4)}`;

/** Impactos de trocar data ou tipo de uma sessão já registrada. */
export function getSessionEditImpacts(
  original: Pick<Session, "date" | "type" | "consumption">,
  next: { date: string; type: string },
): ChangeImpacts {
  const previousDate = original.date.slice(0, 10);
  const nextDate = next.date.slice(0, 10);
  const dateChanged = previousDate !== nextDate;
  const typeChanged = original.type !== next.type;
  const totalConsumed = Number(original.consumption?.total_consumed) || 0;
  const impacts: ChangeImpacts = [];

  if (dateChanged && totalConsumed > 0 && monthYear(previousDate) !== monthYear(nextDate)) {
    impacts.push(
      `O consumo desta sessão (${formatLiters(totalConsumed)}) passará de ${monthYear(previousDate)} `
      + `para ${monthYear(nextDate)} nos relatórios e na evolução do estoque.`,
    );
  }

  if (typeChanged) {
    impacts.push(`Nas estatísticas por tipo, a sessão passará a contar como "${next.type}" em vez de "${original.type}".`);
  }

  if ((dateChanged || typeChanged) && original.consumption?.is_united) {
    impacts.push(
      `O lote de saldo gerado por esta sessão (se mantiver o nome automático) passará a se chamar `
      + `"Saldo ${nextDate} - ${next.type}".`,
    );
  }

  return impacts;
}

/** Impactos de uma saída ou ajuste manual em um lote. */
export function getStockChangeImpacts(
  operation: ManualStockOperation,
  lotName: string,
  available: number,
  quantity: number,
): ChangeImpacts {
  const result = operation === "Saída" ? Math.round((available - quantity) * 100) / 100 : quantity;
  const impacts: ChangeImpacts = [];

  if (result <= 0) {
    impacts.push(
      `O lote "${lotName}" ficará zerado: sai da lista do estoque e não poderá ser usado como fonte de consumo em novas sessões.`,
    );
  }

  if (operation === "Ajuste" && result !== available) {
    const difference = Math.round((result - available) * 100) / 100;
    impacts.push(
      `O estoque total ${difference > 0 ? "aumentará" : "diminuirá"} ${formatLiters(Math.abs(difference))}, `
      + "registrado como ajuste nos relatórios.",
    );
  }

  return impacts;
}
