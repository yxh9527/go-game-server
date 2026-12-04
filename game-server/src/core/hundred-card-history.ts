import type { RoomState } from "../../../shared/types.ts";
import type { GameContext } from "./game-types.ts";
import type { NativeHistoryContext } from "../../../shared/native-history-types.ts";
import type { CardShoeHistoryDetail } from "./card-shoe-types.ts";
import type {
  HundredHistoryTable,
  HundredHistoryResult,
  HundredHistoryExtra,
  DevelopmentHundredHistoryExports,
} from "./hundred-history-types.ts";
import { rel } from "../rel.ts";
import { env } from "../../../shared/rpc/env.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const local = env.isDev
  ? await rel<DevelopmentHundredHistoryExports>(
      import.meta.url,
      "../../../cache/game-server/hundred-history.ts",
      v,
    )
  : null;
const { queryHundredHistory } = await rel<typeof import("./game-history.ts")>(
  import.meta.url,
  "./game-history.ts",
  v,
);

export function record(
  rawTable: RoomState,
  result: HundredHistoryResult,
  viewers: ReadonlyMap<number, unknown>,
  io: { env?: string } = {},
) {
  const table = rawTable as unknown as HundredHistoryTable;
  if (io.env === "prod") return;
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
  local?.record(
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
  const ctx = rawCtx as unknown as NativeHistoryContext & {
    table: HundredHistoryTable;
    session: { userId?: number };
    runtime?: { env?: string };
  };
  if (local && ctx.runtime?.env !== "prod")
    return local.list(ctx.table, Number(ctx.session.userId));
  // The existing native adapter forwards opaque legacy log fields. This view
  // describes the list branch; it adds no validation of those remote fields.
  return queryHundredHistory(ctx) as Promise<{ gameRoomId: number; list: number[] }>;
}
export async function detail(
  rawCtx: GameContext,
  inning: number,
): Promise<CardShoeHistoryDetail | null> {
  const ctx = rawCtx as unknown as NativeHistoryContext & {
    table: HundredHistoryTable;
    session: { userId?: number };
    runtime?: { env?: string };
  };
  if (local && ctx.runtime?.env !== "prod")
    return local.detail(ctx.table, Number(ctx.session.userId), inning);
  // Preserve the existing trusted display projection of the remote log.
  return queryHundredHistory(ctx, inning) as Promise<CardShoeHistoryDetail | null>;
}
