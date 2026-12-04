import type {
  ScratchHistoryContext,
  ScratchHistoryTable,
  ScratchHistoryStoredRow,
  ScratchHistoryRawLog,
  ScratchHistoryAccount,
  ScratchHistoryResult,
  ScratchHistoryWin,
} from "./history-types.ts";
import { createHash } from "node:crypto";
import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { prizeFromMask } = await rel<typeof import("./rules.ts")>(import.meta.url, "./rules.ts", v);
const TTL_SECONDS = 180,
  WINDOW_MS = 31 * 86400000;
function parse(value: unknown): unknown {
  try {
    return typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    return null;
  }
}
function decodeRecord(
  row: ScratchHistoryStoredRow,
  table: ScratchHistoryTable,
  account: ScratchHistoryAccount,
): ScratchHistoryWin | null {
  if (
    Number(row?.userId) !== account.userId ||
    Number(row?.agentId) !== account.agentId ||
    row?.currency !== account.currency
  )
    return null;
  const record = parse(row.log) as ScratchHistoryRawLog | null;
  if (
    Number(record?.roomType) !== table.roomType ||
    Number(record?.roomId) !== table.roomId ||
    Number(record?.gameRoomId) !== table.gameRoomId
  )
    return null;
  if (
    !record ||
    typeof record.serialNo !== "string" ||
    !record.serialNo ||
    !Number.isSafeInteger(record.faceValue) ||
    !table.config.denominations.includes(record.faceValue as number)
  )
    return null;
  try {
    const prize = prizeFromMask(record.huMask, table.config.winMultipliers);
    if (
      prize.huCount !== record.huCount ||
      prize.multiplier !== record.multiplier ||
      record.amount !== (record.faceValue as number) * (prize.multiplier - 1)
    )
      return null;
    return {
      serialNo: record.serialNo,
      faceValue: record.faceValue as number,
      huMask: (record.huMask as number[]).slice(),
      ...prize,
      roomType: table.roomType,
      amount: record.amount as number,
    };
  } catch {
    return null;
  }
}
export async function list(rawCtx: ScratchHistoryContext): Promise<ScratchHistoryResult> {
  const ctx = rawCtx;
  const { table, session, runtime } = ctx;
  const account = {
    agentId: Number(session.agentId),
    userId: Number(session.userId),
    currency: String(session.currency || ""),
  };
  if (
    !Number.isSafeInteger(account.agentId) ||
    account.agentId < 0 ||
    account.agentId !== Number(table.agentId) ||
    !Number.isSafeInteger(account.userId) ||
    account.userId <= 0 ||
    !account.currency ||
    ![61, 63].includes(Number(table.roomType)) ||
    !Number.isSafeInteger(table.roomId) ||
    table.roomId <= 0
  )
    throw new Error("Invalid trusted scratch history scope");
  // Native 6121 has no paging/time filters. Canonical server-owned parameters
  // give repeated requests one key; raw client objects never reach this key.
  const gameId = Number(ctx.financialGameId ?? table.cfg?.finance_game_id ?? table.roomType);
  const normalized = {
    ...account,
    gameId,
    roomType: table.roomType,
    roomId: table.roomId,
    gameRoomId: table.gameRoomId,
    page: 1,
    size: 100,
    windowMs: WINDOW_MS,
    sortDesc: true,
  };
  const key =
    "scratch-history:v3:" + createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
  const state = (runtime.scratchHistoryReads ||= { pending: new Map() });
  if (state.pending.has(key)) return state.pending.get(key)!;
  const bus = runtime.rpc?.bus,
    gateway = runtime.rpc?.gateway || runtime.gateway;
  const task = (async () => {
    let cached: Partial<ScratchHistoryResult> | null | undefined;
    try {
      cached = parse(await bus?.getCache(key)) as Partial<ScratchHistoryResult> | null;
    } catch {
      /* Read ES if cache is unavailable. */
    }
    // Preserve the original trusted cache projection: only its room ID and
    // result container are checked here, without claiming row revalidation.
    if (cached?.gameRoomId === table.gameRoomId && Array.isArray(cached.winInfo))
      return cached as ScratchHistoryResult;
    if (!gateway?.getScratchHistory)
      throw new Error("Scratch settlement history service unavailable");
    const endTime = Date.now();
    const response = await gateway.getScratchHistory({
      ...account,
      gameId,
      roomType: table.roomType,
      roomId: table.roomId,
      gameRoomId: table.gameRoomId,
      size: 100,
      startTime: endTime - WINDOW_MS,
      endTime,
    });
    if (!Array.isArray(response?.records)) throw new Error("Invalid scratch ES history response");
    const seen = new Set<string>(),
      winInfo: ScratchHistoryWin[] = [];
    for (const row of response.records as (ScratchHistoryStoredRow | null)[]) {
      const data = Number(row?.gameId) === gameId ? decodeRecord(row!, table, account) : null;
      if (data && !seen.has(data.serialNo)) {
        seen.add(data.serialNo);
        winInfo.push(data);
      }
      if (winInfo.length === 100) break;
    }
    const result = { gameRoomId: table.gameRoomId, winInfo: winInfo.reverse() };
    try {
      await bus?.setCache(key, JSON.stringify(result), TTL_SECONDS);
    } catch {
      /* ES remains authoritative. */
    }
    return result;
  })();
  state.pending.set(key, task);
  try {
    return await task;
  } finally {
    if (state.pending.get(key) === task) state.pending.delete(key);
  }
}
