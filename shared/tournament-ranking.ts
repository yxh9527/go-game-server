import type {
  TournamentEliminationInput,
  TournamentEliminatedPlayer,
  TournamentEliminationGroup,
  TournamentEliminationOrder,
  TournamentFinalRankInput,
} from "./tournament-projection-types.ts";
// Elimination order is worst place first: smaller opening stack, then smaller
// numeric UID. Every player receives a distinct place; awards are never split.
export function tournamentEliminationGroups<T>(
  players: readonly T[],
): TournamentEliminationGroup<T>[];
export function tournamentEliminationGroups(players: unknown): TournamentEliminationGroup[];
export function tournamentEliminationGroups(players: unknown): TournamentEliminationGroup[] {
  if (!Array.isArray(players) || players.length > 5000)
    throw new Error("Invalid tournament elimination list");
  const seen = new Set<number>(),
    groups = new Map<number, TournamentEliminatedPlayer[]>();
  for (const player of players as readonly (TournamentEliminationInput | null | undefined)[]) {
    if (
      !player ||
      !Number.isSafeInteger(player.uid) ||
      (player.uid as number) <= 0 ||
      seen.has(player.uid as number) ||
      player.point !== 0 ||
      !Number.isSafeInteger(player.openingPoint) ||
      (player.openingPoint as number) <= 0
    )
      throw new Error("Invalid settled tournament stack");
    seen.add(player.uid as number);
    const group = groups.get(player.openingPoint as number) || [];
    group.push(player as TournamentEliminatedPlayer);
    groups.set(player.openingPoint as number, group);
  }
  return [...groups]
    .sort(([a], [b]) => a - b)
    .map(([openingPoint, members]) => ({
      openingPoint,
      players: members.slice().sort((a, b) => a.uid - b.uid),
    }));
}

export const tournamentEliminationOrder = ((players: unknown) =>
  tournamentEliminationGroups(players).flatMap(
    (group) => group.players,
  )) as TournamentEliminationOrder;

export function validateTournamentFinalRanks(players: unknown): void {
  if (!Array.isArray(players) || !players.length || players.length > 5000)
    throw new Error("Invalid final tournament roster");
  const ids = new Set<number>(),
    ranks = new Set<number>();
  for (const player of players as readonly TournamentFinalRankInput[]) {
    const uid = player.userId ?? player.uid;
    if (
      !Number.isSafeInteger(uid) ||
      (uid as number) <= 0 ||
      ids.has(uid as number) ||
      !Number.isSafeInteger(player.rank) ||
      (player.rank as number) < 1 ||
      (player.rank as number) > players.length ||
      ranks.has(player.rank as number)
    )
      throw new Error("Final tournament ranks must be unique and contiguous");
    ids.add(uid as number);
    ranks.add(player.rank as number);
  }
}
