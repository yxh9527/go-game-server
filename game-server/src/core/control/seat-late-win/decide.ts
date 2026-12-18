import { selectControlCandidate } from "../orchestrator";
import type { LateWinDecideInput, LateWinDecision } from "./types";

/**
 * Imminent-win gate: NATURAL alone → allow without RPC; with PLAYER_LOSE,
 * prefer NATURAL (pool can afford → let human win).
 */
export async function decideLateWin(input: LateWinDecideInput): Promise<LateWinDecision> {
  const lose = input.lose;
  if (!lose) return null;
  return selectControlCandidate(
    { finance: input.finance },
    {
      requestId: input.requestId,
      roundId: input.roundId,
      gameId: input.gameId,
      agent: input.agent,
      level: input.level,
      currencyType: input.currencyType,
      userId: input.userId,
      candidates: [input.natural, lose],
      preferredMode: input.preferredMode ?? "NATURAL",
      tableId: input.tableId,
      roomId: input.roomId,
      roomType: input.roomType,
      now: input.now,
    },
  );
}
