import type { GameSession, PlayerSession, RoomState } from "../../../../shared/types";
import type { StoredFairProof } from "../fair/types";
import type {
  RoomTransportContext,
  RoomTransportSocket,
  RoomTransportSession,
  RoomTransportTable,
} from "./types";

export function createRoomTransport({
  runtime,
  PUSH,
  codec,
  seatView,
  fair,
  hundredContexts,
  projectPlayerNotes,
}: RoomTransportContext) {
  const hydrationAcks = new Set([
    PUSH.ROOM_TYPE_RESULT, PUSH.ROOM_LOGIN, PUSH.USER_LEVEL_ROOM, PUSH.ROOM_DISSMISS,
    PUSH.PING, PUSH.ROOM_PING, 9999,
  ]);
  const playerNotePushes = new Set([
    PUSH.ROOM_INFO, PUSH.JOIN_ROOM, PUSH.DZPK_PUSH_RANKINGLIST, PUSH.DZPK_PUSH_WATCHGAME,
  ]);
  const singleHundredPushes = new Set([
    PUSH.GAME_STATE, PUSH.DEAL_CARDS_AND_ODDS, PUSH.SHOWDOWN_POKERS, PUSH.PLAYER_NUM_CHANGE,
    PUSH.BET_BROADCAST, PUSH.PLAYER_BALANCE_UPDATE, PUSH.BET_RESPONSE, PUSH.SHUFFLING_POKERS,
    PUSH.DZPK_PUSH_BLOCKCHAIN_NOTIFY,
    6233, 6234, 6235, 6236, 6237, 6238, 6240, 6241, 6242, 6243, 6244,
  ]);
  // Phase/animation packets must not wait on fair proof IO. Holding them until
  // flush makes settle UI show shuffle cues, then the real shuffle phase is empty.
  const fairImmediatePushes = new Set([
    PUSH.GAME_STATE,
    PUSH.SHOWDOWN_POKERS,
    PUSH.SHUFFLING_POKERS,
    PUSH.MB_ROOM_BET_SETTLE,
    PUSH.DEAL_CARDS_AND_ODDS,
    PUSH.BET_BROADCAST,
    PUSH.BET_RESPONSE,
    PUSH.PLAYER_BALANCE_UPDATE,
    PUSH.PLAYER_NUM_CHANGE,
  ]);

  // Both the publishing table and the socket's current table must authorize a private control.
  function permitsRecipient(table: RoomTransportTable, msgid: number, uid: unknown) {
    return !table.config?.privateSeatMessages?.includes(msgid) ||
      table.members?.some((member) => Number(member.uid) === Number(uid));
  }

  function send(
    ws: RoomTransportSocket,
    msgid: number,
    payload?: unknown,
    source?: { table: RoomTransportTable; active(): boolean },
  ) {
    if (ws.readyState !== 1) return;
    const session = runtime.registry.session(ws);
    // Keep destination snapshots out of the original scene until it is ready.
    if (session?.roomHydrating && !hydrationAcks.has(msgid)) return;
    const table = session && session.inRoom !== false
      ? runtime.registry.getTable(session.roomId, session.agentId, session.gameId)
      : null;
    if (table) {
      if (!permitsRecipient(table, msgid, session!.userId)) return;
      payload = seatView.projectSeatMessage(table as RoomState, session! as PlayerSession, msgid, payload);
    }
    if (playerNotePushes.has(msgid)) payload = projectPlayerNotes(payload, session?.playerPanelNotes);
    if (msgid === PUSH.ROOM_TYPE_RESULT && table?.roomType != null && payload &&
        typeof payload === "object" && "conf" in payload && typeof payload.conf === "object") {
      const overlay = table.config?.hundredOverlayByRoomType?.[table.roomType];
      if (overlay != null && runtime.configs.some(
        (row) => Number(row.state ?? 1) === 1 && Number(row.room_type) === overlay,
      )) {
        payload = {
          ...payload,
          openHundredGame: Boolean(session?.openHundredGame),
          conf: { ...payload.conf, hundredSwitch: true },
        };
      }
    }
    const frame = codec.encodeFrame(msgid, payload);
    const deliver = () => {
      const proofTable = source?.table ?? table;
      const held = Boolean(proofTable?.fairPersistence?.pending.size);
      const sendFrame = () => {
        if (held && runtime.registry.session(ws) !== session) return;
        if (held && source && !source.active()) return;
        if (
          held &&
          !source &&
          table &&
          runtime.registry.getTable(session?.roomId, session?.agentId, session?.gameId) !== table
        )
          return;
        if (ws.readyState === 1) ws.send(frame);
      };
      if (held && fairImmediatePushes.has(msgid)) {
        sendFrame();
        return;
      }
      fair.deliverAfterFairProof(proofTable, ws, frame, sendFrame);
    };
    if (runtime.wallet.deliver) runtime.wallet.deliver(deliver);
    else deliver();
  }

  function tableIo(table: RoomTransportTable) {
    const selected = (session: RoomTransportSession, msgid: number) =>
      table.kind !== "hundred" ||
      !singleHundredPushes.has(msgid) ||
      (Number(session.hundredRoomId ?? session.roomId) === Number(table.roomId) &&
        String(session.hundredGameId ?? session.gameId) === String(table.gameId));
    const subscribed = (session: RoomTransportSession) =>
      table.kind === "hundred"
        ? session.hundredRoomIds?.has(Number(table.roomId)) ||
          (!session.hundredRoomIds && Number(session.roomId) === Number(table.roomId))
        : Number(session.roomId) === Number(table.roomId);
    const active = (session: RoomTransportSession) =>
      !session.superseded &&
      session.authenticated !== false &&
      Number(session.agentId || 0) === Number(table.agentId || 0) &&
      subscribed(session) &&
      (table.kind === "hundred"
        ? session.hundredInRoom === true || session.inRoom !== false
        : session.inRoom !== false && String(session.gameId || table.gameId) === String(table.gameId));
    function deliver(ws: RoomTransportSocket, session: RoomTransportSession, msgid: number, payload: unknown) {
      const source = { table, active: () =>
        active(session) && selected(session, msgid) &&
        runtime.registry.getTable(table.roomId, table.agentId, table.gameId) === table,
      };
      if (msgid === PUSH.MB_SNC_ROOM_STATE || msgid === PUSH.MB_ROOM_BET_SETTLE) {
        const contexts = hundredContexts(session, table);
        if (selected(session, PUSH.GAME_STATE) && !contexts.includes(2)) contexts.push(2);
        for (const customData of contexts) send(ws, msgid, { ...(payload as object), customData }, source);
      } else send(ws, msgid, payload, source);
    }
    return {
      env: runtime.env,
      log: runtime.log,
      lotteryTable: table,
      wallet: runtime.wallet,
      writeFairProof: (record: StoredFairProof) =>
        (runtime.gateway || runtime.rpc?.gateway)!.fairProof("write", { record }),
      send,
      prepareRoundSeats(roomInfo: unknown) {
        for (const [ws, session] of runtime.registry.sessions) {
          if (
            session.inRoom !== false &&
            session.roomId === table.roomId &&
            Number(session.agentId || 0) === Number(table.agentId || 0) &&
            session.gameId === table.gameId &&
            seatView.needsSeatViewRefresh(table as RoomState, session as PlayerSession)
          ) send(ws, PUSH.ROOM_INFO, roomInfo);
        }
      },
      sessionFor(uid: unknown): PlayerSession | undefined {
        for (const session of runtime.registry.sessions.values())
          if (active(session) && Number(session.userId) === Number(uid)) return session as PlayerSession;
      },
      broadcast(msgid: number, payload?: unknown) {
        // A game marks its private controls; they never have a broadcast audience.
        if (table.config?.privateSeatMessages?.includes(msgid)) return;
        for (const [ws, session] of runtime.registry.sessions)
          if (active(session) && selected(session, msgid)) deliver(ws, session, msgid, payload);
      },
      sendUser(uid: unknown, msgid: number, payload?: unknown) {
        if (!permitsRecipient(table, msgid, uid)) return;
        for (const [ws, session] of runtime.registry.sessions) {
          if (active(session) && selected(session, msgid) && Number(session.userId) === Number(uid)) {
            deliver(ws, session, msgid, payload);
            if (msgid === PUSH.MB_ROOM_BET_SETTLE && !selected(session, PUSH.GAME_STATE))
              sendWalletPoint(ws, session);
          }
        }
      },
      forEachPlayer(fn: (session: GameSession) => void) {
        for (const [ws, session] of runtime.registry.sessions) {
          if (active(session)) {
            session.ws = ws;
            fn(session as GameSession);
          }
        }
      },
    };
  }
  function sendWalletPoint(ws: RoomTransportSocket, session: RoomTransportSession) {
    // Both ordinary and hundred native clients assign 9212 directly to walletAmount.
    send(ws, PUSH.GAME_POINT_UPDATE, Number(session.wallet));
  }
  return { send, tableIo, sendWalletPoint };
}
