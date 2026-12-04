import type { RoomConfig } from "../../../../shared/types.ts";
import type { ScratchSettings, ScratchMethod } from "./entry-types.ts";
import type { ScratchHistoryContext } from "./history-types.ts";
import type {
  ScratchEngineTable,
  ScratchEngineSession,
  ScratchEngineContext,
  ScratchEngineOptions,
  ScratchRequest,
  ScratchServiceResult,
  DevelopmentScratchTicketsExports,
} from "./engine-types.ts";
import { rel } from "../../rel.ts";
import { env } from "../../../../shared/rpc/env.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { ERROR, kindOf, prizeFromMask } = await rel<typeof import("./rules.ts")>(
  import.meta.url,
  "./rules.ts",
  v,
);
const local = env.isDev
  ? await rel<DevelopmentScratchTicketsExports>(
      import.meta.url,
      "../../../../cache/game-server/scratch-tickets.ts",
      v,
    )
  : null;
const history = await rel<typeof import("./history.ts")>(import.meta.url, "./history.ts", v);
const { walletOf } = await rel<typeof import("../../wallet/index.ts")>(
  import.meta.url,
  "../../wallet/index.ts",
  v,
);
const { validWager } = await rel<typeof import("../../core/wager.ts")>(
  import.meta.url,
  "../../core/wager.ts",
  v,
);
export { prizeFromMask };

export function createScratchTable(
  roomId: number,
  roomType: number,
  roomRow: RoomConfig,
  config: ScratchSettings,
): ScratchEngineTable {
  return {
    gameId: config.id,
    kind: config.kind,
    roomId: Number(roomId),
    roomType: Number(roomType) || config.roomTypes[0],
    cfg: roomRow || {},
    config,
    gameRoomId: Number(roomId) + 1000000,
    roomIndex: Number(roomRow?.room_index ?? config.defaultRoomIndex ?? 0),
  };
}
export function scratchConf(rawTable: ScratchEngineTable) {
  const table = rawTable;
  const cfg = table.config;
  return {
    roomType: cfg.confRoomType,
    playMode: 0,
    gameRoomConfigId: Number(table.cfg?.game_room_config_id || cfg.defaultConfigId),
    gglParams: {
      gameName: cfg.gameName,
      title: cfg.title,
      gameRoomConfigId: Number(table.cfg?.game_room_config_id || cfg.defaultConfigId),
      maxBet: Number(table.cfg?.hundred_max_bet || cfg.defaultMaxBet),
      roomIndex: table.roomIndex,
    },
  };
}
export function multiRoomSnapshot(rawTable: ScratchEngineTable) {
  const table = rawTable;
  return {
    roomType: table.roomType,
    roomId: table.roomId,
    gameRoomId: table.gameRoomId,
    playMode: 0,
    roomIndex: table.roomIndex,
    maintenance: Number(table.cfg?.state ?? 1) !== 1,
    denominations: table.config.denominations.slice(),
    winMultipliers: table.config.winMultipliers.slice(),
    gglParams: scratchConf(table).gglParams,
  };
}
export async function multiBet(rawCtx: ScratchEngineContext, request: unknown = {}) {
  const ctx = rawCtx;
  const body = request as ScratchRequest;
  const faceValue = body.faceValue;
  const failure = (code: number) => ({
    ...base(ctx.table, ctx.session),
    code,
    faceValue,
    roomType: ctx.table.roomType,
    gglKind: kindOf(ctx.table).toUpperCase(),
  });
  // Native multi-bet sends exactly one immediate ticket. Other purchase modes
  // stay on the independent scratch interface with its ownership checks.
  if (Number(ctx.table.cfg?.state ?? 1) !== 1) return failure(95041);
  if (
    body.revealMode !== "RANDOM_BUY_REVEAL" ||
    body.serialFull !== "" ||
    body.kind !== kindOf(ctx.table) ||
    !Number.isSafeInteger(faceValue) ||
    !ctx.table.config.denominations.includes(faceValue as number) ||
    (faceValue as number) > Number(ctx.table.cfg?.hundred_max_bet || ctx.table.config.defaultMaxBet)
  )
    return failure(ERROR.INVALID);
  const result = await scratchRequest({ ...rawCtx, multiBet: true }, "reveal", body);
  // Echo the denomination even on errors so the native BUYING row can unlock.
  return {
    ...result,
    faceValue,
    roomType: ctx.table.roomType,
    gglKind: kindOf(ctx.table).toUpperCase(),
  };
}
function service(ctx: ScratchEngineContext) {
  if (ctx.runtime?.scratchTickets) return ctx.runtime.scratchTickets;
  if (local && ctx.runtime?.env !== "prod") {
    // Resident owner preserves inventory and wallet tasks across hot replacement.
    const owner = ctx.runtime || ctx.table;
    return local.createScratchTickets({ resident: (owner.scratchTicketState ||= {}) });
  }
  throw Object.assign(new Error("Production scratch ticket service is not configured"), {
    code: ERROR.STORAGE,
  });
}
function base(table: ScratchEngineTable, session: ScratchEngineSession) {
  return {
    code: 0,
    roomId: table.roomId,
    gameRoomId: table.gameRoomId,
    roomTypeCode: table.roomType,
    walletAmount: Number(session.wallet),
  };
}
export async function scratchRequest(
  rawCtx: ScratchEngineContext,
  method: ScratchMethod,
  request: unknown = {},
): Promise<ScratchServiceResult & { roomId: number; gameRoomId: number; roomTypeCode: number }> {
  const ctx = rawCtx;
  let body = request as ScratchRequest;
  const { table, session } = ctx;
  body = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  try {
    if (body.kind !== undefined && body.kind !== kindOf(table))
      throw Object.assign(new Error("Wrong ticket kind"), { code: ERROR.INVALID });
    const buying =
      method === "purchase" || (method === "reveal" && body.revealMode === "RANDOM_BUY_REVEAL");
    if (buying) {
      if (
        table.closing ||
        table.retired ||
        Number(table.cfg?.state ?? 1) !== 1 ||
        session.roomClosing ||
        session.roomHydrating ||
        (session.inRoom === false && !ctx.multiBet)
      ) {
        throw Object.assign(new Error("Scratch purchase window is closed"), {
          code: ERROR.STORAGE,
        });
      }
      const value = body.faceValue;
      if (
        !Number.isSafeInteger(value) ||
        (value as number) <= 0 ||
        !table.config.denominations.includes(value as number) ||
        (value as number) > Number(table.cfg?.hundred_max_bet || table.config.defaultMaxBet)
      ) {
        throw Object.assign(new Error("Invalid scratch denomination"), { code: ERROR.INVALID });
      }
      let count = 1;
      if (method === "purchase") {
        const book = body.purchaseMode === "FULL_BOOK";
        if (!book && body.purchaseMode !== "RANDOM_SINGLE")
          throw Object.assign(new Error("Invalid purchase mode"), { code: ERROR.INVALID });
        const items = book ? body.bookId7List : body.serialFulls;
        if (!Array.isArray(items) || !items.length || items.length > (book ? 5 : 100))
          throw Object.assign(new Error("Invalid ticket quantity"), { code: ERROR.INVALID });
        count = items.length * (book ? 20 : 1);
      }
      const wallet = walletOf(ctx);
      if (
        !ctx.runtime?.scratchTickets?.authoritative &&
        !validWager((value as number) * count, wallet.available(session))
      )
        throw Object.assign(new Error("Insufficient available balance"), { code: ERROR.BALANCE });
    }
    const result = await service(ctx)[method](ctx, body);
    if (!result || typeof result !== "object" || !Number.isInteger(result.code))
      throw new Error("Scratch service returned no valid result");
    if (
      method === "reveal" &&
      !(ctx.runtime?.scratchTickets?.authoritative && result.finalReportStored === true) &&
      result.code === 0 &&
      typeof result.serialFull === "string" &&
      result.serialFull.length > 0 &&
      Number.isSafeInteger(result.faceValue) &&
      (result.faceValue as number) > 0 &&
      Number.isSafeInteger(result.winAmount)
    ) {
      table.recordUserCenter?.(
        [
          {
            uid: session.userId,
            score: (result.winAmount as number) - (result.faceValue as number),
            xiaZhuData: result.faceValue as number,
            walletAmount: result.walletAmount,
          },
        ],
        {
          key: result.serialFull,
          inning: 1,
          originRoomId: result.purchaseRoomId,
          endedAt: result.claimedAt,
          publicResult: {
            serialFull: result.serialFull,
            faceValue: result.faceValue as number,
            winAmount: result.winAmount as number,
            huMask: result.huMask || [],
            huCount: result.huCount,
            multiplier: result.multiplier,
            winInfo: {
              serialNo: result.serialFull,
              faceValue: result.faceValue as number,
              amount: (result.winAmount as number) - (result.faceValue as number),
              huMask: result.huMask || [],
              huCount: result.huCount,
              multiplier: result.multiplier,
            },
          },
        },
      );
    }
    return { ...base(table, session), ...result };
  } catch (error: unknown) {
    const err = error as { message?: unknown; code?: unknown } | null;
    ctx.runtime?.log?.error?.("scratch " + method + " failed", err?.message || String(err));
    return {
      ...base(table, session),
      code: (Object.values(ERROR) as readonly unknown[]).includes(err?.code)
        ? (err!.code as number)
        : ERROR.STORAGE,
      pendingTickets: [],
      denominations: table.config.denominations.slice(),
      winMultipliers: table.config.winMultipliers.slice(),
      accumulatedWin: 0,
      accumulatedWinByKind: { GGL1: 0, GGL2: 0 },
      newTickets: [],
      failedItems: [],
      matchedSerials: [],
      searchType: body.searchType,
      purchaseMode: body.purchaseMode,
    };
  }
}
export function scratchState(
  table: ScratchEngineTable,
  session: ScratchEngineSession,
  ctx: ScratchEngineOptions = {},
) {
  return scratchRequest({ ...ctx, table, session }, "state");
}
export function buyTicket(
  table: ScratchEngineTable,
  session: ScratchEngineSession,
  body: unknown,
  ctx: ScratchEngineOptions = {},
) {
  return scratchRequest({ ...ctx, table, session }, "reveal", body);
}
export async function scratchHistory(rawCtx: ScratchEngineContext) {
  const ctx = rawCtx;
  if (ctx.runtime?.scratchTickets?.authoritative)
    return { gameRoomId: ctx.table.gameRoomId, winInfo: await service(ctx).history(ctx) };
  if (local && ctx.runtime?.env !== "prod")
    return { gameRoomId: ctx.table.gameRoomId, winInfo: await service(ctx).history(ctx) };
  return history.list(rawCtx as ScratchHistoryContext);
}
