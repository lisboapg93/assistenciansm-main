import { findMemberByName, getMemberDisplayName, type MemberDisplayData } from "@/lib/memberDisplay";
import type { Session } from "@/types/database";

export function getMembersWithoutParticipation<T extends MemberDisplayData & { is_socio_nucleo: boolean }>(
  members: T[] | undefined,
  sessions: Pick<Session, "explanador" | "leitor">[] | undefined,
) {
  const sociosNucleo = members?.filter((member) => member.is_socio_nucleo) || [];
  const explanadores = new Set<T>();
  const leitores = new Set<T>();
  const memberCache = new Map<string, T | undefined>();
  const resolve = (name: string) => {
    if (!memberCache.has(name)) memberCache.set(name, findMemberByName(members, name));
    return memberCache.get(name);
  };
  sessions?.forEach((session) => {
    const explanador = session.explanador ? resolve(session.explanador) : undefined;
    const leitor = session.leitor ? resolve(session.leitor) : undefined;
    if (explanador) explanadores.add(explanador);
    if (leitor) leitores.add(leitor);
  });

  const byDisplayName = (a: T, b: T) =>
    getMemberDisplayName(a).localeCompare(getMemberDisplayName(b), "pt-BR");
  return {
    naoExplanaram: sociosNucleo.filter((member) =>
      !explanadores.has(member),
    ).sort(byDisplayName),
    naoLeram: sociosNucleo.filter((member) =>
      !leitores.has(member),
    ).sort(byDisplayName),
  };
}
