import type { RoomState } from "../../../shared/types";
import type { HundredBet } from "./hundred-types";
import type { ResolvedWallet } from "../wallet/types";
import type {
  AuthorityTable,
  AuthorityMetadata,
  AuthorityRound,
} from "../wallet/authority-types";
interface HundredFinanceTable {
  inning?: unknown;
  lotteryRound?: AuthorityRound & { inning: number };
}
// Shared by card, incremental-card and wheel games. Bots keep their room-only
// wallet. Financial identity stays on the actual inning through settlement retries.
export function financeRound(rawTable: RoomState) {
  const table = rawTable as unknown as HundredFinanceTable;
  const inning = Number(table.inning);
  if (!table.lotteryRound || table.lotteryRound.inning !== inning) table.lotteryRound = { inning };
  return table.lotteryRound;
}
export function wagerFinance(
  wallet: ResolvedWallet,
  rawTable: RoomState,
  bets: readonly HundredBet[],
  factor = 1,
  attemptId?: string,
): AuthorityMetadata | undefined {
  const table = rawTable as unknown as AuthorityTable;
  const controller = wallet.lotteryFor ? wallet.lotteryFor(table) : wallet.lottery;
  if (!controller) return undefined;
  const round = financeRound(rawTable);
  controller.identity(table, round);
  return {
    finance: {
      kind: "bet",
      table,
      round,
      bets: bets.map((b) => ({
        areaId: attemptId ? "smart:" + attemptId + ":" + String(b.areaId) : String(b.areaId),
        amount: b.total * factor,
      })),
    },
  };
}
export function creditFinance(
  wallet: ResolvedWallet,
  rawTable: RoomState,
  kind: string,
): AuthorityMetadata {
  const table = rawTable as unknown as AuthorityTable;
  return (wallet.lotteryFor ? wallet.lotteryFor(table) : wallet.lottery)
    ? { finance: { kind, table, round: financeRound(rawTable) } }
    : {};
}
export const usesLottery = (wallet: ResolvedWallet, table: RoomState) =>
  !!(wallet.lotteryFor ? wallet.lotteryFor(table as unknown as AuthorityTable) : wallet.lottery);
