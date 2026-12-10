import type { RoomState } from "../../../../../shared/types";
import type { GameContext } from "../../game-types";
import type { CardShoeHistoryDetail } from "./types";
import type {
  HundredHistoryTable,
  HundredHistoryResult,
  HundredHistoryExtra,
} from "../types";
import * as history from "../room-history";

export function record(
  rawTable: RoomState,
  result: HundredHistoryResult,
  viewers: ReadonlyMap<number, unknown>,
  _io?: { env?: string },
) {
  const table = rawTable as unknown as HundredHistoryTable;
  const extras = new Map<number, HundredHistoryExtra>();
  for (const [uid, data] of result.bankerSettlements || [])
    extras.set(uid, {
      bankerInningData: {
        bankerTotalWinLoseMap: result.bankerTotalWinLoseMap!,
        bankerAreaTotalBet: { 1: data.normalTotalBet, 2: data.specialTotalBet },
        bankerInningInfoMap: {
          [uid]: {
            dataMap: Object.fromEntries(
              data.areas.map((a) => [a.bankerType, { score: a.score, proportion: a.proportion }]),
            ),
          },
        },
      },
    });
  history.record(
    table,
    {
      showdownPokers: result.showdownPokers || { other: result.player, banker: result.banker },
      showdownTypes: result.showdownTypes || { other: result.p, banker: result.b },
      winAreaIds: result.areas.slice(),
    },
    viewers,
    result.settlements!,
    extras,
  );
}

export async function list(rawCtx: GameContext): Promise<{ gameRoomId: number; list: number[] }> {
  return history.list(rawCtx.table as unknown as HundredHistoryTable, rawCtx.session.userId);
}
export async function detail(
  rawCtx: GameContext,
  inning: number,
): Promise<CardShoeHistoryDetail | null> {
  return history.detail(rawCtx.table as unknown as HundredHistoryTable, rawCtx.session.userId, inning);
}
