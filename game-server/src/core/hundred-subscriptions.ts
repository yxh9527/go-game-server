import type {
  HundredRoutingContext,
  HundredRoutingRuntime,
  HundredRoutingSession,
  HundredRoutingPayload,
} from "./hundred-routing-types";
import type { MessageSocket, MessageSession } from "../message-processing-types";
import type {
  RoomTransportContext,
  RoomTransportSocket,
  RoomTransportSession,
  RoomTransportTable,
} from "./room-transport-types";
import type { StoredFairProof } from "./fair-types";
import type { GameRuntime, PlayerSession, RoomState } from "../../../shared/types";
import type {
  HundredSubscriptionEntry,
  HundredSubscriptionSession,
  HundredSubscriptionTable,
  HundredConfiguredGame,
  HundredSubscriptionRuntime,
  HundredRoomRequest,
  HundredSubscriptionRequest,
  HundredSubscriptionGameLookup,
  HundredSubscriptionIO,
  HundredConfigCheck,
} from "./hundred-subscription-types";
import { bindRoomGame, gameForNewRoom } from "../game-release";
// Both native multi-bet panels share one socket, but own separate customData contexts.
import {
  canonicalHundredRows,
  canonicalHundredRoom,
  hundredMode,
  assertHundredAgentOwner,
} from "../../../shared/game-server-routing";
// Keep the selected single table independent from those cross-game subscriptions.
export function configuredHundredRooms(
  rawRuntime: GameRuntime,
  game: HundredConfiguredGame,
  session: PlayerSession,
  checkConfig: HundredConfigCheck = (..._extra: unknown[]) => {},
) {
  const runtime = rawRuntime as unknown as HundredSubscriptionRuntime;
  if (game.kind === "hundred") assertHundredAgentOwner(rawRuntime, session.agentId!);
  return canonicalHundredRows(
    runtime.configs || [],
    runtime.registry.tables.values(),
    session.agentId,
  )
    .filter((row) => Number(row.state ?? 1) === 1 && game.roomTypes.includes(Number(row.room_type)))
    .map((row) => {
      checkConfig(row);
      const id = Number(row.game_room_config_id) * 10000 + Number(row.room_index || 0);
      let table =
        runtime.registry
          .listAgentGameRooms(session.agentId, game.id)
          .find(
            (table) =>
              table.kind === "hundred" &&
              Number(table.roomType) === Number(row.room_type) &&
              hundredMode(table) === hundredMode(row),
          ) || runtime.registry.getTable(id, session.agentId, game.id);
      if (!table) {
        const roomType = Number(row.room_type);
        const current = gameForNewRoom(rawRuntime, roomType);
        const creator = current?.kind === "hundred" ? current : game;
        table = bindRoomGame(creator.createTable(id, roomType, row), creator) as HundredSubscriptionTable;
        runtime.registry.setTable(id, table, session.agentId, game.id);
      }
      return table;
    });
}

export function createHundredSubscriptions(
  rawRuntime: GameRuntime,
  gameOf: HundredSubscriptionGameLookup,
  ioFor: HundredSubscriptionIO,
  checkConfig: HundredConfigCheck,
) {
  const runtime = rawRuntime as unknown as HundredSubscriptionRuntime;
  const selected = (s: HundredSubscriptionSession, t: HundredSubscriptionTable) =>
    s.hundredInRoom === true &&
    s.hundredGameId === t.gameId &&
    Number(s.hundredRoomId) === Number(t.roomId);
  function entries(session: HundredSubscriptionSession) {
    if (!session.hundredSubscriptions) {
      session.hundredSubscriptions = new Map();
      for (const id of session.hundredRoomIds || []) {
        const table = runtime.registry.getTable(id, session.agentId, session.hundredGameId);
        if (table)
          session.hundredSubscriptions.set(Number(id), {
            gameId: table.gameId,
            roomId: Number(id),
            contexts: new Set<number>(selected(session, table) ? [] : [2]),
          });
      }
    }
    return session.hundredSubscriptions;
  }
  function tableFor(session: HundredSubscriptionSession, entry: HundredSubscriptionEntry) {
    return runtime.registry.getTable(entry.roomId, session.agentId, entry.gameId);
  }
  function reconcile(
    session: HundredSubscriptionSession,
    oldIds: ReadonlyMap<number, HundredSubscriptionEntry>,
  ) {
    const subscriptions = entries(session);
    for (const [id, entry] of subscriptions) {
      const table = tableFor(session, entry);
      if (!table || (!entry.contexts.size && !selected(session, table))) subscriptions.delete(id);
    }
    const current =
      session.hundredInRoom === true
        ? runtime.registry.getTable(session.hundredRoomId, session.agentId, session.hundredGameId)
        : null;
    if (current && !subscriptions.has(Number(current.roomId)))
      subscriptions.set(Number(current.roomId), {
        gameId: current.gameId,
        roomId: Number(current.roomId),
        contexts: new Set(),
      });
    session.hundredRoomIds = new Set<number>(subscriptions.keys());
    for (const [id, previous] of oldIds) {
      if (subscriptions.has(id)) continue;
      const table = tableFor(session, previous);
      if (!table) continue;
      if (table.kind === "hundred") {
        gameOf(table.roomType, table)!.onLeave({ runtime: rawRuntime, table, session, io: ioFor(table) });
        ioFor(table).broadcast(6207, {
          roomType: table.roomType,
          roomId: id,
          playerNum: table.people,
        });
      }
    }
    for (const [id, entry] of subscriptions) {
      const table = tableFor(session, entry);
      if (table!.kind !== "hundred") continue;
      const added = !table!.visitors?.has(Number(session.userId));
      gameOf(table!.roomType, table!)!.enter(table!, session);
      if (added)
        ioFor(table!).broadcast(6207, {
          roomType: table!.roomType,
          roomId: id,
          playerNum: table!.people,
        });
    }
  }
  function rooms(session: HundredSubscriptionSession, request: HundredRoomRequest) {
    const game = gameOf(Number(request.roomType));
    if (!game || !(game.kind === "hundred" || game.multiRoomSnapshot)) return [];
    const ids = Array.isArray(request.roomIds)
      ? new Set<number>(request.roomIds.map(Number))
      : null;
    const canonicalIds =
      ids &&
      new Set<number>(
        [...ids].map((id) => {
          const row = (runtime.configs || []).find(
            (row) =>
              Number(row.room_type) === Number(request.roomType) &&
              Number(row.game_room_config_id) * 10000 + Number(row.room_index || 0) === id,
          );
          const canonical =
            row &&
            canonicalHundredRoom(
              runtime.configs!,
              row,
              runtime.registry.tables.values(),
              session.agentId,
            );
          return canonical
            ? Number(canonical.game_room_config_id) * 10000 + Number(canonical.room_index || 0)
            : id;
        }),
      );
    return configuredHundredRooms(rawRuntime, game, session, checkConfig).filter(
      (t) => !canonicalIds || canonicalIds.has(Number(t.roomId)),
    );
  }
  return {
    rooms,
    select(session: HundredSubscriptionSession, rawTable: RoomState) {
      const table = rawTable as unknown as HundredSubscriptionTable;
      const before = new Map(entries(session));
      session.hundredRoomId = table.roomId;
      session.hundredGameId = table.gameId;
      session.hundredInRoom = true;
      reconcile(session, before);
    },
    register(session: HundredSubscriptionSession, body: HundredSubscriptionRequest = {}) {
      const context = Number(body.customData) || 0;
      const requests = Array.isArray(body.mulRoomTypeList)
        ? body.mulRoomTypeList
        : body.roomType != null
          ? [
              {
                roomType: body.roomType,
                ...(Array.isArray(body.roomIds) ? { roomIds: body.roomIds } : {}),
              },
            ]
          : [];
      const targets = [
        ...new Map(
          requests.flatMap((r) => rooms(session, r)).map((t) => [Number(t.roomId), t]),
        ).values(),
      ];
      const subscriptions = entries(session),
        before = new Map(subscriptions);
      for (const entry of subscriptions.values()) entry.contexts.delete(context);
      for (const table of targets) {
        const id = Number(table.roomId);
        if (!subscriptions.has(id))
          subscriptions.set(id, { roomId: id, gameId: table.gameId, contexts: new Set() });
        subscriptions.get(id)!.contexts.add(context);
        subscriptions.get(id)!.lastContext = context;
      }
      reconcile(session, before);
      return targets;
    },
    unregister(session: HundredSubscriptionSession, body: HundredSubscriptionRequest = {}) {
      const subscriptions = entries(session),
        before = new Map(subscriptions);
      const types =
        body.mulRoomTypeList?.map((r) => Number(r.roomType)) ||
        (body.roomType != null ? [Number(body.roomType)] : []);
      for (const entry of subscriptions.values()) {
        const table = tableFor(session, entry);
        if (!table || (types.length && !types.includes(Number(table.roomType)))) continue;
        if (body.customData == null) entry.contexts.clear();
        else entry.contexts.delete(Number(body.customData) || 0);
      }
      reconcile(session, before);
    },
    leave(session: HundredSubscriptionSession) {
      const before = new Map(entries(session));
      session.hundredInRoom = false;
      session.hundredSubscriptions!.clear();
      reconcile(session, before);
    },
    target(session: HundredSubscriptionSession, roomId: unknown, roomType: unknown) {
      const entry = entries(session).get(Number(roomId));
      const table = entry && tableFor(session, entry);
      return table && (roomType == null || Number(roomType) === Number(table.roomType))
        ? table
        : null;
    },
    context(session: HundredSubscriptionSession, table: RoomState) {
      const entry = entries(session).get(Number(table.roomId));
      return entry?.contexts.has(entry.lastContext!)
        ? entry.lastContext!
        : ([...(entry?.contexts || [])][0] ?? 2);
    },
  };
}

export function hundredContexts(session: HundredSubscriptionSession, table: RoomState) {
  const entry = session.hundredSubscriptions?.get(Number(table.roomId));
  if (entry?.gameId === table.gameId) return [...entry!.contexts];
  return session.hundredRoomIds?.has(Number(table.roomId)) ? [2] : [];
}

export function createRoomTransport({
  runtime,
  PUSH,
  codec,
  seatView,
  fair,
  subscriptionsModule,
  projectPlayerNotes,
}: RoomTransportContext) {
  function send(ws: RoomTransportSocket, msgid: number, payload?: unknown) {
    if (ws.readyState === 1) {
      const session = runtime.registry.session(ws);
      // The original scene must not consume the destination's snapshots while
      // its bundle is preparing. Connection/exit acknowledgments remain valid.
      if (
        session?.roomHydrating &&
        ![
          PUSH.ROOM_TYPE_RESULT,
          PUSH.ROOM_LOGIN,
          PUSH.USER_LEVEL_ROOM,
          PUSH.ROOM_DISSMISS,
          PUSH.PING,
          PUSH.ROOM_PING,
          9999,
        ].includes(msgid)
      )
        return;
      const table =
        session?.inRoom !== false && session
          ? runtime.registry.getTable(session.roomId, session.agentId, session.gameId)
          : null;
      if (table)
        payload = seatView.projectSeatMessage(
          table as RoomState,
          session! as PlayerSession,
          msgid,
          payload,
        );
      if (
        [
          PUSH.ROOM_INFO,
          PUSH.JOIN_ROOM,
          PUSH.DZPK_PUSH_RANKINGLIST,
          PUSH.DZPK_PUSH_WATCHGAME,
          PUSH.NIUNIU_INNING_BEGIN_INFO,
        ].includes(msgid)
      )
        payload = projectPlayerNotes(payload, session?.playerPanelNotes);
      const hostHundredType = (
        { 19: 50, 25: 51, 24: 52, 31: 60, 26: 62 } as Record<number, number | undefined>
      )[Number((payload as { roomType?: unknown } | null | undefined)?.roomType)];
      if (
        msgid === PUSH.ROOM_TYPE_RESULT &&
        hostHundredType &&
        runtime.configs.some(
          (row) => Number(row.state ?? 1) === 1 && Number(row.room_type) === hostHundredType,
        )
      ) {
        payload = {
          ...(payload as object),
          openHundredGame: Boolean(session?.openHundredGame),
          conf: { ...(payload as { conf?: object }).conf, hundredSwitch: true },
        };
      }
      const frame = codec.encodeFrame(msgid, payload);
      const deliver = () => {
        const held = Boolean(table?.fairPersistence?.pending.size);
        fair.deliverAfterFairProof(table, ws, frame, () => {
          if (held && runtime.registry.session(ws) !== session) return;
          if (
            held &&
            table &&
            runtime.registry.getTable(session?.roomId, session?.agentId, session?.gameId) !== table
          )
            return;
          if (ws.readyState === 1) ws.send(frame);
        });
      };
      if (runtime.wallet.deliver) runtime.wallet.deliver(deliver);
      else deliver();
    }
  }
  function tableIo(table: RoomTransportTable) {
    const singleHundredPushes = new Set<number>([
      PUSH.GAME_STATE,
      PUSH.DEAL_CARDS_AND_ODDS,
      PUSH.SHOWDOWN_POKERS,
      PUSH.PLAYER_NUM_CHANGE,
      PUSH.BET_BROADCAST,
      PUSH.PLAYER_BALANCE_UPDATE,
      PUSH.BET_RESPONSE,
      PUSH.SHUFFLING_POKERS,
      6233,
      6234,
      6235,
      6236,
      6237,
      6238,
      6240,
      6241,
      6242,
      6243,
      6244,
    ]);
    const selected = (session: RoomTransportSession, msgid: number) =>
      table.kind !== "hundred" ||
      !singleHundredPushes.has(msgid) ||
      (Number(session.hundredRoomId ?? session.roomId) === Number(table.roomId) &&
        String(session.hundredGameId ?? session.gameId) === String(table.gameId));
    const subscribed = (session: RoomTransportSession) =>
      table.kind === "hundred"
        ? session?.hundredRoomIds?.has(Number(table.roomId)) ||
          (!session?.hundredRoomIds && Number(session?.roomId) === Number(table.roomId))
        : Number(session?.roomId) === Number(table.roomId);
    const active = (session: RoomTransportSession | null | undefined) =>
      session &&
      !session.superseded &&
      session.authenticated !== false &&
      Number(session.agentId || 0) === Number(table.agentId || 0) &&
      subscribed(session) &&
      (table.kind === "hundred"
        ? (session as RoomTransportSession).authenticated !== false &&
          (session.hundredInRoom === true || session.inRoom !== false)
        : session.inRoom !== false &&
          String(session.gameId || table.gameId) === String(table.gameId));
    function deliver(
      ws: RoomTransportSocket,
      session: RoomTransportSession,
      msgid: number,
      payload: unknown,
    ) {
      if ([PUSH.MB_SNC_ROOM_STATE, PUSH.MB_ROOM_BET_SETTLE].includes(msgid)) {
        const contexts = subscriptionsModule.hundredContexts(session, table);
        if (selected(session!, PUSH.GAME_STATE) && !contexts.includes(2)) contexts.push(2);
        for (const customData of contexts) send(ws, msgid, { ...(payload as object), customData });
      } else send(ws, msgid, payload);
    }
    return {
      env: runtime.env,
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
          ) {
            send(ws, PUSH.ROOM_INFO, roomInfo);
          }
        }
      },
      sessionFor(uid: unknown): PlayerSession | undefined {
        return [...runtime.registry.sessions.values()].find(
          (session: RoomTransportSession) =>
            active(session) && Number(session!.userId) === Number(uid),
        ) as PlayerSession | undefined;
      },
      broadcast(msgid: number, payload?: unknown) {
        for (const ws of runtime.registry.sessions.keys()) {
          const session = runtime.registry.session(ws);
          if (active(session) && selected(session!, msgid)) {
            deliver(ws, session!, msgid, payload);
          }
        }
      },
      sendUser(uid: unknown, msgid: number, payload?: unknown) {
        // Private action options are valid only for a seated member. An
        // observer must never receive 3426, because the client calculates
        // its all-in amount from a seat and gets null for observers.
        if (
          msgid === PUSH.DZPK_OPERATION_PUSH &&
          !(table.members || []).some((member) => Number(member.uid) === Number(uid))
        ) {
          return;
        }
        for (const ws of runtime.registry.sessions.keys()) {
          const session = runtime.registry.session(ws);
          if (
            active(session) &&
            selected(session!, msgid) &&
            Number(session!.userId) === Number(uid)
          ) {
            deliver(ws, session!, msgid, payload);
            if (msgid === PUSH.MB_ROOM_BET_SETTLE && !selected(session!, PUSH.GAME_STATE)) {
              sendWalletPoint(ws, session!);
            }
          }
        }
      },
      forEachPlayer(fn: (session: import("../../../shared/types").GameSession) => void) {
        for (const [ws, session] of runtime.registry.sessions) {
          if (active(session)) {
            session.ws = ws;
            fn(session as import("../../../shared/types").GameSession);
          }
        }
      },
    };
  }
  function pushPoint(ws: RoomTransportSocket, session: RoomTransportSession) {
    // The shared native model assigns 9212 directly to walletAmount, including
    // ordinary seat games. A uid/point envelope corrupts its numeric balance.
    send(ws, PUSH.GAME_POINT_UPDATE, Number(session.wallet));
  }
  function sendWalletPoint(ws: RoomTransportSocket, session: RoomTransportSession) {
    // common_model assigns this payload directly; native hundred views also accept a number.
    send(ws, PUSH.GAME_POINT_UPDATE, Number(session.wallet));
  }
  return { send, tableIo, pushPoint, sendWalletPoint };
}

export function createHundredRouting({
  runtime: rawRuntime,
  SEND,
  PUSH,
  gameOf,
  subscriptions,
  hundredOwner,
  assertHundredAgentOwner,
  registeredHundredGame,
  hundredTable,
  ctxOf,
  send,
  sendWalletPoint,
  processRoomMessage,
}: HundredRoutingContext) {
  const runtime = rawRuntime as unknown as HundredRoutingRuntime;
  function leaveHundred(ws: MessageSocket, session: HundredRoutingSession): void {
    const table = runtime.registry.getTable(
      session.hundredRoomId,
      session.agentId,
      session.hundredGameId,
    );
    subscriptions.leave(session);
    if (table)
      gameOf(table.roomType, table)!.onMessage!(ctxOf(ws, session, table), SEND.EXIT, {
        roomType: table.roomType,
      });
    if (table && session.gameId === table.gameId) session.inRoom = false;
  }

  async function processGameMessage(
    ws: MessageSocket,
    msgid: number,
    rawPayload: unknown,
    rawSession: MessageSession,
    currentSession: () => boolean,
  ): Promise<unknown> {
    const payload = rawPayload as HundredRoutingPayload,
      session = rawSession as HundredRoutingSession;
    // Inline shortcuts intentionally subscribe to OTHER games (60 -> 58, 62 -> 50).
    const hundredContext =
      gameOf(payload?.roomType)?.kind === "hundred" ||
      payload?.mulRoomTypeList?.some((row) => gameOf(row.roomType)?.kind === "hundred") ||
      (payload?.roomType == null && registeredHundredGame(session));
    if (hundredContext) {
      await hundredOwner(session.agentId);
      assertHundredAgentOwner(rawRuntime, session.agentId!);
    }
    // Discovery and registration must follow the request, without changing the selected table.
    if (
      msgid === SEND.GR_GET_ALL_ROOMS_REQ &&
      (gameOf(payload?.roomType)?.kind === "hundred" || gameOf(payload?.roomType)?.multiBet)
    ) {
      const tables = subscriptions.rooms(session, payload);
      send(
        ws,
        PUSH.GR_GET_ALL_ROOMS_RES,
        tables.map((t) => gameOf(t.roomType, t)!.siblingRoomPayload!(t)),
      );
      return;
    }
    if (msgid === SEND.MB_REG_ROOMS_REQ) {
      const body = payload || {};
      const tables = subscriptions.register(session, body),
        customData = Number(body.customData) || 0;
      send(ws, PUSH.MB_REG_ROOMS_RES, {
        mulRoomTypeList: tables.map((t) => ({ roomType: t.roomType, roomId: t.roomId })),
        customData,
      });
      send(ws, PUSH.MB_REGED_ROOM_INFOS, {
        roomInfos: tables.map((t) => {
          const game = gameOf(t.roomType, t);
          return game!.multiRoomSnapshot?.(t, session) ?? game!.enterSnapshot!(t, session);
        }),
        customData,
      });
      return;
    }
    if (msgid === SEND.MB_UNREG_ROOMS_REQ) {
      const body = payload || {};
      subscriptions.unregister(session, body);
      send(
        ws,
        PUSH.MB_UNREG_ROOMS_RES,
        Object.keys(body).length
          ? {
              mulRoomTypeList: body.mulRoomTypeList || [],
              customData: Number(body.customData) || 0,
            }
          : {},
      );
      return;
    }
    if (msgid === SEND.MB_ROOM_BET_REQ) {
      const body = payload || {},
        table = subscriptions.target(session, body.roomId, body.roomType);
      if (!table || table.kind !== "hundred") {
        send(ws, PUSH.MB_ROOM_BET_RES, {
          roomId: Number(body.roomId) || 0,
          roomType: Number(body.roomType) || 0,
          customData: Number(body.customData ?? 2),
          points: session.wallet,
          code: 95041,
        });
      } else {
        const request = {
          ...body,
          customData: body.customData ?? subscriptions.context(session, table),
        };
        await gameOf(table.roomType, table)!.placeBet!(
          ctxOf(ws, session, table, request),
          request,
          PUSH.MB_ROOM_BET_RES,
        );
        sendWalletPoint(ws, session);
      }
      return;
    }
    if (msgid === SEND.MB_GGLE_BET_REQ) {
      const body = payload || {},
        table = subscriptions.target(session, body.roomId, body.roomType);
      const game = table && gameOf(table.roomType, table);
      const enabled =
        table &&
        runtime.configs.some(
          (row) =>
            Number(row.state ?? 1) === 1 &&
            Number(row.room_type) === table.roomType &&
            Number(row.game_room_config_id) === Number(table.cfg?.game_room_config_id) &&
            Number(row.room_index || 0) === table.roomIndex,
        );
      if (!game?.multiBet || !enabled) {
        send(ws, PUSH.MB_GGLE_BET_RES, {
          code: 95041,
          roomId: Number(body.roomId) || 0,
          faceValue: body.faceValue,
          walletAmount: Number(session.wallet),
        });
        return;
      }
      const result = await game.multiBet(ctxOf(ws, session, table, body), body);
      send(ws, PUSH.MB_GGLE_BET_RES, result);
      sendWalletPoint(ws, session);
      return;
    }
    // The native Bairen overlay logs in independently, then sends 6105 without
    // 2102. Its room selection must not replace the normal Holdem roomId/gameId.
    const hundredRequest = [
      6107,
      6111,
      6129,
      6130,
      6131,
      6132,
      6133,
      6134,
      6135,
      SEND.ENTER,
      SEND.EXIT,
      SEND.BET,
      SEND.MB_REG_ROOMS_REQ,
      SEND.MB_UNREG_ROOMS_REQ,
      SEND.MB_ROOM_BET_REQ,
      SEND.GR_GET_ALL_ROOMS_REQ,
      SEND.REQUEST_100_RECORD,
      SEND.REQUEST_ONE_RECORD,
    ].includes(msgid);
    if (
      hundredRequest &&
      (gameOf(payload?.roomType)?.kind === "hundred" ||
        (payload?.roomType == null && registeredHundredGame(session)))
    ) {
      const entering = msgid === SEND.ENTER;
      const registered = runtime.registry.getTable(
        session.hundredRoomId,
        session.agentId,
        session.hundredGameId,
      );
      const table = (
        entering ? hundredTable(session, payload) : registered
      ) as HundredSubscriptionTable | null;
      if (table && payload?.roomType != null && Number(payload.roomType) !== Number(table.roomType))
        return;
      if (table) {
        if (entering) {
          if (session.gameId === table.gameId && Number(session.roomId) === Number(table.roomId)) {
            // Direct Hundred scenes announce readiness with 6105, not the
            // seat games' 2111. Release their initial snapshot at that point.
            session.roomHydrating = false;
          }
          if (
            session.hundredInRoom &&
            (session.hundredRoomId !== table.roomId || session.hundredGameId !== table.gameId)
          ) {
            leaveHundred(ws, session);
          }
          subscriptions.select(session, table);
        }
        if (msgid === SEND.EXIT) {
          leaveHundred(ws, session);
          return;
        }
        const historyRequest = [SEND.REQUEST_100_RECORD, SEND.REQUEST_ONE_RECORD].includes(msgid);
        const targetId = historyRequest
          ? Number(payload?.roomId ?? payload?.gameRoomId ?? table.roomId)
          : msgid === SEND.MB_ROOM_BET_REQ
            ? Number(payload?.roomId)
            : table.roomId;
        if (
          historyRequest &&
          (session.hundredInRoom !== true || !session.hundredRoomIds?.has(targetId))
        ) {
          send(ws, PUSH.RETURN_100_RECORD, { gameRoomId: targetId || table.roomId, list: [] });
          return;
        }
        if (
          [SEND.BET, SEND.MB_ROOM_BET_REQ].includes(msgid) &&
          (session.hundredInRoom !== true || !session.hundredRoomIds?.has(Number(targetId)))
        )
          return;
        const target =
          targetId === Number(table.roomId)
            ? table
            : session.hundredRoomIds?.has(targetId)
              ? runtime.registry.getTable(targetId, session.agentId, table.gameId)
              : null;
        if (target)
          await gameOf(target.roomType, target)!.onMessage!(
            ctxOf(ws, session, target, payload || {}),
            msgid,
            payload || {},
          );
        return;
      }
      if (entering) return;
    }
    return processRoomMessage(ws, msgid, rawPayload, rawSession, currentSession);
  }
  return { leaveHundred, processGameMessage };
}
