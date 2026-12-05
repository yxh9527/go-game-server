import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  HandlerDisplayContext,
  HandlerDisplayRuntime,
  HandlerDisplaySession,
  HandlerDisplayRequest,
  DevelopmentRecordResult,
  DevelopmentHistoryProvider,
} from "./handler-display-types";
import type { RoomState } from "../../../../shared/types";
import type { NativeHistoryContext } from "../../../../shared/native-history-types";
import { boundRoomGame } from "../../game-release";
import { gameHistoryRecords } from "./records";

export async function queryHundredHistory(ctx: NativeHistoryContext, inning?: unknown) {
  if (
    inning != null &&
    (typeof inning !== "number" || !Number.isSafeInteger(inning) || inning <= 0)
  )
    return null;
  const records = await gameHistoryRecords(ctx, inning == null ? {} : { inningNum: inning }),
    table = ctx.table;
  if (inning == null) return { gameRoomId: table.roomId, list: records.map((r) => r.inning) };
  const row = records.find((r) => r.inning === inning);
  if (!row) return null;
  const detail = structuredClone(row.detail);
  // Existing finance logs may contain public result fields directly in detail.
  return {
    ...detail,
    gameRoomId: table.roomId,
    currInning: inning,
    winAreaIds: detail.winAreaIds || detail.winningAreas || [],
    betDetailTableMap: detail.betDetailTableMap || {},
  };
}

export function createHandlerDisplay({
  runtime: rawRuntime,
  SEND,
  PUSH,
  fair,
  roomEntry,
  send,
  localHttp,
}: HandlerDisplayContext) {
  const runtime = rawRuntime as unknown as HandlerDisplayRuntime;
  async function processRoomMessage(
    ws: import("../../types").MessageSocket,
    msgid: number,
    rawPayload: unknown,
    rawSession: import("../../types").MessageSession,
    currentSession: () => boolean,
  ) {
    const payload = rawPayload as HandlerDisplayRequest,
      session = rawSession as HandlerDisplaySession;
    if (msgid === SEND.SEND_BLOCKCHAIN_VERIFY || msgid === SEND.SEND_BLOCKCHAIN_INFO) {
      const roomId = Number(payload?.gameRoomId || session.roomId);
      const candidates = runtime.registry
        .listAgentGameRooms(session.agentId)
        .filter(
          (item) =>
            Number(item.roomId) === roomId &&
            (payload?.roomType == null || Number(item.roomType) === Number(payload.roomType)),
        );
      const table = candidates.length === 1 ? candidates[0] : null;
      const allowed = session.authenticated === true && table && !table.closing;
      if (msgid === SEND.SEND_BLOCKCHAIN_VERIFY) {
        send(
          ws,
          PUSH.DZPK_RESULT_BLOCKCHAIN_VERIFY,
          allowed ? fair.fairCodeList(table, session.userId) : [],
        );
      } else {
        const data = allowed
          ? fair.fairCodeDetail(table, session.userId, payload?.currentInning)
          : null;
        send(
          ws,
          PUSH.DZPK_RESULT_BLOCKCHAIN_INFO,
          data || {
            currentInning: Number(payload?.currentInning) || 0,
            notarizationCode: "",
            pokerList: [],
            roomConfig: "{}",
          },
        );
      }
      return;
    }
    return roomEntry.processRoomMessage(ws, msgid, rawPayload, rawSession, currentSession);
  }

  function getDevHoldemRecordDetail(
    roomId: number,
    inningNum: number,
    userId?: number,
    agentId?: number,
  ): DevelopmentRecordResult {
    if (runtime.env !== "dev") return null;
    // Keep the legacy no-user endpoint for games which explicitly support it.
    // A scoped request can never fall back to another agent's table.
    const scoped = userId != null && agentId != null;
    if (!scoped && (userId != null || agentId != null)) return null;
    let chosen: { table: RoomState; provider: DevelopmentHistoryProvider } | undefined;
    for (const table of runtime.registry.tables.values()) {
      if (Number(table.roomId) !== roomId || (scoped && Number(table.agentId) !== agentId)) continue;
      const game = boundRoomGame(table);
      const provider = game?.kind === "normal" ? game.developmentHistory : undefined;
      if (!provider || (!scoped && !provider.unscoped) || (provider.accepts && !provider.accepts(table))) continue;
      if (!chosen || chosen.provider.priority > provider.priority) chosen = { table, provider };
    }
    return chosen ? chosen.provider.read(chosen.table, inningNum, userId) : null;
  }

  function handleLocalRequest(req: IncomingMessage, res: ServerResponse): boolean {
    return localHttp?.handleLocalRequest(rawRuntime, req, res) || false;
  }
  return { processRoomMessage, getDevHoldemRecordDetail, handleLocalRequest };
}
