import { resumeSeat } from "./core/seat/reconnect";
import type { SeatDepartureTable } from "./core/seat/types";
import type {
  TableMessageContext,
  TableMessageRuntime,
  TableMessageSession,
  TableMessageError,
  RoomEntryContext,
  RoomEntryRuntime,
  RoomEntrySession,
  RoomEntryPayload,
  RoomEntryTable,
  MessageProcessingContext,
  MessageRuntime,
  MessageSocket,
  RoomLoginContext,
  RoomLoginRuntime,
  RoomLoginSession,
  RoomLoginRequest,
  RoomDepartureContext,
  DepartureTable,
  DepartureSession,
  DepartureGame,
  RequestDispatchContext,
  ControlSocket,
  ControlSession,
  ControlSocketState,
  ControlRuntime,
  ControlHooks,
  ControlCredentials,
  ControlIdentity,
  ControlEntry,
} from "./types";
import type { RoomState, SessionClaimResult, SessionFlag, GameRuntime } from "../../shared/types";
import { createHash, randomUUID } from "node:crypto";
import { SEND as ROOM_MESSAGES } from "./messages";
import { seatFundingOf } from "./core/seat/funding-policy";
import { currentWagerWindow, markReceivedWager } from "./core/hundred/wager-window";
import { rememberSessionAuthToken } from "./core/session-renewal";

export function createSessionControl(
  rawRuntime: GameRuntime,
  { send, close, kickId }: ControlHooks,
) {
  const runtime = rawRuntime as unknown as ControlRuntime;
  const state = (runtime.sessionControl ||= {
    sequence: 0,
    latest: new Map<string, number>(),
    queues: new Map<string, Promise<unknown>>(),
    sockets: new WeakMap<ControlSocket, ControlSocketState>(),
  });
  state.pendingLogins ||= new Map<number, number>();
  if (!state.latestKeysByUser) {
    state.latestKeysByUser = new Map<number, Set<string>>();
    for (const key of state.latest.keys()) {
      const uid = Number(key.slice(key.lastIndexOf(":") + 1)),
        keys = state.latestKeysByUser!.get(uid) || new Set<string>();
      keys.add(key);
      state.latestKeysByUser!.set(uid, keys);
    }
  }
  const distributed = runtime.bus?.gameSessions || null;
  state.instanceId ||= distributed?.instanceId || randomUUID();
  const accountKey = (s: ControlSession) => `${Number(s.agentId) || 0}:${Number(s.userId)}`;
  function pruneLatest(userId: unknown) {
    const uid = Number(userId);
    if (!uid) return;
    if (
      [...state.pendingLogins!.values()].some((id) => id === uid) ||
      [...runtime.registry.sessions.values()].some((s) => Number(s.userId) === uid)
    )
      return;
    for (const key of state.latestKeysByUser!.get(uid) || []) state.latest.delete(key);
    state.latestKeysByUser!.delete(uid);
  }
  function socketState(ws: ControlSocket) {
    if (!state.sockets.has(ws)) state.sockets.set(ws, {});
    return state.sockets.get(ws)!;
  }
  function serialize<T>(key: string, action: () => T | PromiseLike<T>) {
    const before = state.queues.get(key) || Promise.resolve();
    const task = before.catch(() => {}).then(action);
    state.queues.set(key, task);
    const clear = () => {
      if (state.queues.get(key) === task) state.queues.delete(key);
    };
    task.then(clear, clear);
    return task;
  }
  async function evict(entries: ControlEntry[], reason: unknown = "replaced") {
    // Revoke the whole old group before waiting for any asynchronous refund.
    for (const [ws, session] of entries) {
      const alreadyRevoked = session.superseded;
      session.superseded = true;
      session.authenticated = false;
      if (!alreadyRevoked) {
        const auxiliaryClosed = reason === "primary-closed" && session.loginRole === "hundred";
        send(
          ws,
          kickId,
          auxiliaryClosed ? { reason: "primary-closed", auxiliary: true } : undefined,
        );
        const disconnect = () =>
          ws.close?.(
            1000,
            auxiliaryClosed ? "Primary connection closed" : "Replaced by a new login",
          );
        if (runtime.wallet?.deliver) runtime.wallet.deliver(disconnect);
        else disconnect();
      }
    }
    await Promise.all(entries.map(([ws]) => close(ws)));
  }
  function revokeLogin(loginId: unknown, reason: unknown = "replaced") {
    if (!loginId) return;
    const entries = [...runtime.registry.sessions].filter(
      ([, session]) => session.loginId === loginId,
    );
    if (entries.length)
      void evict(entries, reason).catch((error: unknown) =>
        runtime.log?.error?.(
          "distributed session eviction failed",
          (error as { message?: unknown }).message,
        ),
      );
    runtime.log?.info?.(`[game-server] session revoked login=${loginId} reason=${reason}`);
  }
  state.unsubscribe?.();
  state.unsubscribe = distributed?.subscribe((message) => {
    try {
      const event = JSON.parse(message) as {
        event?: unknown;
        loginId?: unknown;
        reason?: unknown;
      } | null;
      if (event?.event === "revoke") revokeLogin(event.loginId, event.reason);
    } catch (error) {
      runtime.log?.error?.(
        "invalid distributed session event",
        error instanceof Error ? error.message : error,
      );
    }
  });
  function peers(session: ControlSession, ws: ControlSocket) {
    return [...runtime.registry.sessions].filter(
      ([other, s]) =>
        other !== ws &&
        accountKey(s) === accountKey(session) &&
        (s.authenticated !== false || s.superseded),
    );
  }
  function retireAuxiliary(ws: ControlSocket, socket: ControlSocketState) {
    socket.closed = true;
    send(ws, kickId, { reason: "primary-closed", auxiliary: true });
    const disconnect = () => ws.close?.(1000, "Primary connection unavailable");
    if (runtime.wallet?.deliver) runtime.wallet.deliver(disconnect);
    else disconnect();
    return false;
  }
  return {
    socketState,
    beginAttempt(userId: unknown) {
      return distributed ? distributed.beginAttempt(userId) : Promise.resolve(++state.sequence);
    },
    begin(ws: ControlSocket, action: (order: number) => unknown, userId: unknown = 0) {
      const socket = socketState(ws);
      if (socket.closed) return Promise.resolve();
      if (socket.loginTask) return socket.loginTask;
      const order = ++state.sequence;
      state.pendingLogins!.set(order, Number(userId) || 0);
      const task = Promise.resolve().then(() => action(order));
      socket.loginTask = task;
      const clear = () => {
        if (socket.loginTask === task) delete socket.loginTask;
        const uid = state.pendingLogins!.get(order);
        state.pendingLogins!.delete(order);
        pruneLatest(uid);
      };
      task.then(clear, clear);
      return task;
    },
    identity(body: ControlIdentity) {
      // The native primary and hundred sockets send the same credential/device.
      return createHash("sha256")
        .update(
          JSON.stringify([String(body.userToken || body.token || ""), String(body.deviceId || "")]),
        )
        .digest("hex");
    },
    accept(
      ws: ControlSocket,
      session: ControlSession,
      order: number,
      credentials: ControlCredentials = {},
    ) {
      return serialize(accountKey(session), async () => {
        const socket = socketState(ws),
          key = accountKey(session);
        if (socket.closed || ws.readyState !== 1) return false;
        if ((state.latest.get(key) || 0) > order) {
          if (credentials.auxiliaryOnly === true) return retireAuxiliary(ws, socket);
          socket.closed = true;
          send(ws, kickId);
          const disconnect = () => ws.close?.(1000, "Replaced by a new login");
          if (runtime.wallet?.deliver) runtime.wallet.deliver(disconnect);
          else disconnect();
          return false;
        }
        let lease: SessionClaimResult | null = null;
        if (distributed) {
          // 1105 carries neither socket channel nor gameId. The native client
          // opens RoomSocket-222 even while openHundredGame is false.
          lease = await distributed.claim(session, {
            identity: session.loginIdentity,
            allowPair: true,
            requirePair: credentials.auxiliaryOnly === true,
            attempt: session.loginAttempt,
          });
          if (lease?.auxiliaryAbsent) return retireAuxiliary(ws, socket);
          if (!lease?.ok)
            throw Object.assign(new Error("Game session claim failed"), {
              code: "SESSION_CLAIM_FAILED",
            });
          session.loginId = lease.loginId;
          session.sessionGeneration = lease.generation;
          session.loginRole = lease.role;
          if (socket.closed || ws.readyState !== 1) {
            await distributed!.release(session);
            return false;
          }
        }
        const existing = peers(session, ws);
        const primary = (existing.length === 1 && existing[0][1]) as ControlSession | undefined;
        const host =
          primary && runtime.registry.getTable(primary.roomId, primary.agentId, primary.gameId);
        const normalTypes = [19, 24, 25, 26, 27, 28, 30, 31, 32];
        const hostType = Number(host?.roomType || primary?.roomType);
        const localPaired =
          primary &&
          !primary.superseded &&
          primary.loginRole !== "hundred" &&
          (credentials.auxiliaryOnly === true
            ? hostType > 0 && hostType !== 101
            : normalTypes.includes(hostType)) &&
          (primary.inRoom === true ||
            (credentials.auxiliaryOnly === true && primary.hasJoined === false)) &&
          primary.loginIdentity === session.loginIdentity &&
          Number(primary.roomId) === Number(session.roomId);
        const paired = lease ? lease.role === "hundred" : localPaired;
        if (credentials.auxiliaryOnly === true && !paired) return retireAuxiliary(ws, socket);
        state.latest.set(key, order);
        const uid = Number(session.userId),
          keys = state.latestKeysByUser!.get(uid) || new Set<string>();
        keys.add(key);
        state.latestKeysByUser!.set(uid, keys);
        session.loginRole = paired ? "hundred" : "primary";
        session.loginGroup = paired
          ? lease?.loginId || primary!.loginGroup
          : lease?.loginId || order;
        if (!paired) {
          try {
            await evict(existing);
          } catch (error) {
            if (lease) await distributed!.release(session);
            throw error;
          }
        }
        if (socket.closed || ws.readyState !== 1) {
          if (lease) await distributed!.release(session);
          return false;
        }
        runtime.registry.bind(ws, session);
        return true;
      });
    },
    // 1105 has no channel field. A compatible second socket is provisional:
    // if it sends a normal join, it is a new primary and replaces the old pair.
    async promote(ws: ControlSocket, session: ControlSession) {
      if (session.loginRole !== "hundred") return;
      if (session.superseded) return;
      if (distributed) {
        const oldLoginId = session.loginId;
        session.loginId = randomUUID();
        try {
          const lease = await distributed.claim(session, {
            identity: session.loginIdentity,
            allowPair: false,
            attempt: await this.beginAttempt(session.userId),
          });
          if (!lease?.ok)
            throw Object.assign(new Error("Game session promotion failed"), {
              code: "SESSION_CLAIM_FAILED",
            });
          session.loginId = lease.loginId;
          session.sessionGeneration = lease.generation;
          session.loginRole = "primary";
          session.loginGroup = lease.loginId;
        } catch (error) {
          session.loginId = oldLoginId;
          throw error;
        }
        return;
      }
      session.loginRole = "primary";
      await evict(peers(session, ws));
    },
    async verify(ws: ControlSocket, session: ControlSession) {
      if (!distributed || !session?.loginId) return true;
      const valid = await distributed.verify(session);
      if (!valid) {
        session.superseded = true;
        session.authenticated = false;
        send(ws, kickId);
        try {
          ws.close?.(1000, "Game session replaced");
        } catch {}
      }
      return valid;
    },
    async withSession<T>(ws: ControlSocket, action: () => T | PromiseLike<T>) {
      const session = runtime.registry.session(ws);
      if (!distributed || !session || session.authenticated === false || !session.loginId)
        return action();
      return distributed.withSession(session, async () => {
        if (session.superseded) return false;
        return action();
      });
    },
    serialize<T>(ws: ControlSocket, action: () => T | PromiseLike<T>) {
      const session = runtime.registry.session(ws);
      return !distributed || !session ? action() : distributed.serialize(session, action);
    },
    async renewAll() {
      if (!distributed) return;
      const current = [...runtime.registry.sessions].filter(
        ([, session]) => session.authenticated !== false && !session.superseded,
      );
      const results = await Promise.allSettled(
        current.map(([, session]) => distributed.renew(session)),
      );
      for (let i = 0; i < results.length; i++)
        if (
          results[i].status === "fulfilled" &&
          !(results[i] as PromiseFulfilledResult<SessionFlag>).value
        ) {
          const session = current[i][1];
          revokeLogin(session.loginId, "lease-lost");
        }
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
    },
    updateRoom(session: ControlSession, table: { roomType?: number }) {
      return !distributed || session.loginRole === "hundred"
        ? Promise.resolve(true)
        : distributed.updateRoom(session, table);
    },
    async release(session: ControlSession) {
      try {
        return distributed && session?.loginId ? await distributed!.release(session) : false;
      } finally {
        pruneLatest(session?.userId);
      }
    },
  };
}

export function createRequestDispatcher({
  runtime,
  sessions,
  codec,
  SEND,
  send,
  processMessage,
  closeSession,
}: RequestDispatchContext) {
  function onMessage(ws: ControlSocket, data: unknown): Promise<unknown> {
    const socket = sessions.socketState(ws);
    if (socket.closed) return Promise.resolve();
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
    if (raw.length > codec.MAX_FRAME_BYTES || (socket.pendingMessages || 0) >= 64) {
      socket.closed = true;
      ws.close?.(raw.length > codec.MAX_FRAME_BYTES ? 1009 : 1008, "Game request limit exceeded");
      return Promise.resolve();
    }
    // Pings do not touch money. Avoid refreshing every account and capturing
    // the entire room graph for each player's ordinary heartbeat.
    const heartbeat =
      raw.length === 8 &&
      raw[0] === 0xc0 &&
      raw.readUInt32BE(4) === 0 &&
      [SEND.PING, SEND.ROOM_PING].includes(raw.readInt16BE(2));
    // Ticket authority owns its atomic money/ownership transaction. Its native
    // request IDs cannot be wrapped in a second staged cash transaction.
    const scratchAuthority =
      runtime.env === "prod" &&
      runtime.scratchTickets?.authoritative &&
      raw.length >= 8 &&
      raw[0] === 0xc0 &&
      [3701, 3702, 3703, 3704, 6127, 6121, 6221].includes(raw.readInt16BE(2));
    // Authenticated room lists and disconnected-seat lookups only read
    // resident state. Keep both available when the cash queue is full.
    const messageId = raw.length >= 8 && raw[0] === 0xc0 ? raw.readInt16BE(2) : 0;
    const login = messageId === SEND.ROOM_LOGIN;
    const entering = login || messageId === ROOM_MESSAGES.SEND_JOIN_ROOM ||
      messageId === ROOM_MESSAGES.LOGIN_ROOM;
    let readOnlyRoomLookup = false;
    let roomLookup = false;
    if (raw.length <= 8192 && raw[0] === 0x7b) {
      try {
        const control = JSON.parse(raw.toString("utf8")) as {
          type?: unknown;
          action?: unknown;
        };
        readOnlyRoomLookup = control.type === "room-pool" &&
          (control.action === "list" || control.action === "resume-seat");
        roomLookup = control.type === "room-pool" &&
          (control.action === "carry-room" || control.action === "hundred-owner" ||
           control.action === "allocate");
      } catch {
        // The original message processor owns malformed JSON handling.
      }
    }
    const cashRequest =
      runtime.wallet.authoritative && !heartbeat && !scratchAuthority && !readOnlyRoomLookup;
    const admission = cashRequest ? (runtime.cashRequestAdmission ||= { pending: 0 }) : null;
    // Bound client closures across sockets before they reach lease/wallet
    // queues. Already accepted work, ticks and close cleanup are not dropped.
    if (admission && admission.pending >= 256) {
      send(ws, 9999, { msgCode: 0, errorMsg: "资金请求处理中，请稍后重试" });
      return Promise.resolve();
    }
    if (admission) admission.pending++;
    const receivedWindow = currentWagerWindow(); // Before either the session or wallet queue.
    const started = entering ? performance.now() : 0;
    const action = () =>
      cashRequest
        ? runtime.wallet.run(
            () => processMessage(ws, data, receivedWindow), runtime,
            entering || roomLookup ? "entry" : undefined,
          )
        : processMessage(ws, data, receivedWindow);
    socket.pendingMessages = (socket.pendingMessages || 0) + 1;
    let task: Promise<unknown>;
    try {
      task = Promise.resolve(
        runtime.bus?.gameSessions ? sessions.withSession(ws, action) : action(),
      );
    } catch (error) {
      socket.pendingMessages!--;
      if (admission) admission.pending--;
      return Promise.reject(error);
    }
    const finished = () => {
      socket.pendingMessages!--;
      if (admission) admission.pending--;
      if (entering) {
        const durationMs = Math.round(performance.now() - started);
        if (durationMs >= 300)
          runtime.log?.warn?.("slow room entry", { messageId, durationMs });
      }
    };
    task.then(finished, finished);
    // Closing waits for business actions that already passed authentication.
    if (!login) {
      const tasks = (socket.actions ||= new Set<Promise<unknown>>());
      tasks.add(task);
      const clear = () => tasks.delete(task);
      task.then(clear, clear);
    }
    return task;
  }
  function onClose(ws: ControlSocket): Promise<unknown> {
    const socket = sessions.socketState(ws);
    socket.closed = true;
    if (socket.closeTask) return socket.closeTask;
    const task = Promise.resolve().then(async () => {
      if (!runtime.wallet.authoritative) await Promise.allSettled([...(socket.actions || [])]);
      return runtime.wallet.authoritative
        ? runtime.wallet.run(() => closeSession(ws), runtime, "entry")
        : closeSession(ws);
    });
    socket.closeTask = task;
    const clear = () => {
      if (socket.closeTask === task) delete socket.closeTask;
    };
    task.then(clear, clear);
    return task;
  }
  return { onMessage, onClose };
}

export function createRoomDeparture({
  runtime,
  PUSH,
  sessions,
  gameOf,
  ctxOf,
  send,
  leaveHundred,
  pushPoint,
  persist,
}: RoomDepartureContext) {
  const leaveTaskStatus = (runtime.leaveTaskStatus ||= new WeakMap<
    Promise<unknown>,
    { settled: boolean }
  >());
  async function finishPendingJoin(session: DepartureSession) {
    const task = session.roomJoinTask;
    if (!task) return;
    try {
      return await task;
    } finally {
      if (session.roomJoinTask === task) delete session.roomJoinTask;
    }
  }
  async function finishPendingLeave(session: DepartureSession) {
    const task = session.leaveTask;
    if (!task) return;
    const status = leaveTaskStatus.get(task) || { settled: false };
    leaveTaskStatus.set(task, status);
    try {
      return await task;
    } finally {
      status.settled = true;
      if (session.leaveTask === task) delete session.leaveTask;
    }
  }
  function sendLeaveResult(ws: ControlSocket, session: DepartureSession, roomId = session.roomId) {
    send(ws, PUSH.USER_LEVEL_ROOM, { roomId, uid: session.userId, type: 1 });
  }
  function rejectSeatedExit(
    ws: ControlSocket,
    session: DepartureSession,
    table: DepartureTable,
    game: DepartureGame | null | undefined,
  ) {
    if (game?.canExitRoom?.(table as RoomState, session) !== false) return false;
    send(ws, 9999, { msgCode: 0, errorMsg: "请先点击“下局站起”，离桌后再退出牌局" });
    return true;
  }
  function leaveTable(
    ws: ControlSocket,
    session: DepartureSession,
    table: DepartureTable,
    game: DepartureGame,
  ) {
    if (session.leaveTask) return finishPendingLeave(session);
    const state = (session.roomLeave ||= {
      table,
      detached: false,
      credited: false,
      persisted: false,
      cash: 0,
    });
    const task = (async () => {
      await runtime.wallet.prepareEntry?.(session, table);
      if (!state.detached) {
        if (table.kind !== "hundred") leaveHundred(session);
        await game.beforeLeave?.(ctxOf(ws, session, table));
        await game.afterRound?.(ctxOf(ws, session, table));
        session.inRoom = false;
        await sessions.updateRoom(session, table);
        state.cash = Number(game.onLeave(ctxOf(ws, session, table)) || 0);
        state.detached = true;
      }
      if (table.kind !== "slots" && Number(table.roomType) !== 101) {
        if (!state.credited) {
          if (state.cash > 0) {
            if (runtime.wallet.credit) {
              const result = (await runtime.wallet.credit(session, state.cash, {
                operation: state,
              })) as { ok?: unknown } | null | undefined;
              if (result?.ok === false) throw new Error("Room cash-out rejected");
            } else session.wallet! += state.cash;
          }
          state.credited = true;
        }
        if (!state.persisted) {
          await runtime.wallet.persist(session);
          state.persisted = true;
        }
      }
      await game.afterRound?.(ctxOf(ws, session, table));
      pushPoint(ws, session);
      // The original client returns to its hall only after receiving 2205
      // for its own uid/roomId. Spectators need the same receipt as players.
      sendLeaveResult(ws, session, table.roomId);
      delete session.roomLeave;
    })();
    // A repeated leave or disconnect waits for the same in-flight operation.
    session.leaveTask = task;
    const status = { settled: false };
    leaveTaskStatus.set(task, status);
    const clearTask = () => {
      status.settled = true;
      if (session.leaveTask === task) delete session.leaveTask;
    };
    task.then(clearTask, clearTask);
    return task;
  }
  async function closeSession(ws: ControlSocket) {
    const session = runtime.registry.session(ws);
    if (!session) {
      runtime.registry.drop(ws);
      return;
    }
    if (session.roomJoinTask)
      await finishPendingJoin(session).catch((error: unknown) =>
        runtime.log?.error?.(
          "closing after room join failed",
          (error as { message?: unknown }).message,
        ),
      );
    if (session.leaveTask) await finishPendingLeave(session);
    if (session.roomLeave)
      await leaveTable(
        ws,
        session,
        session.roomLeave.table,
        gameOf(session.roomLeave.table.roomType, session.roomLeave.table)!,
      );
    const table = runtime.registry.getTable(session.roomId, session.agentId, session.gameId);
    await runtime.wallet.prepareEntry?.(session, table ?? undefined);
    leaveHundred(session);
    const game = table ? gameOf(table.roomType, table) : null;
    if (table && game && session.inRoom !== false) {
      if (table.kind === "normal" && game.onDisconnect?.(ctxOf(ws, session, table))) {
        session.inRoom = false;
      } else {
        await leaveTable(ws, session, table, game);
      }
    } else if (session.inRoom !== false) {
      await persist(session);
    }
    runtime.registry.drop(ws);
    await sessions.release(session);
  }
  return {
    finishPendingJoin,
    finishPendingLeave,
    leaveTaskStatus,
    sendLeaveResult,
    rejectSeatedExit,
    leaveTable,
    closeSession,
  };
}

export function createRoomLogin({
  runtime: rawRuntime,
  sessions,
  gameOf,
  hundredOwner,
  assertHundredAgentOwner,
  gameServerForRoom,
  gameServerSlot,
  PUSH,
  send,
}: RoomLoginContext) {
  const runtime = rawRuntime as unknown as RoomLoginRuntime;
  function login(
    ws: ControlSocket,
    rawPayload: unknown,
    existingSession?: Pick<ControlSession, "authenticated"> | null,
  ): Promise<unknown> | undefined {
    let session = existingSession as RoomLoginSession | null | undefined;
    const payload = rawPayload as RoomLoginRequest | null | undefined;

    // Repeated 1105 on an authenticated socket cannot reset its room/money.
    if (session?.authenticated !== false && session) return;
    return sessions.begin(
      ws,
      async (order) => {
        const body = payload || {};
        session = {
          userId: Number(body.userId || 0),
          name: String(body.userId || "player"),
          clubId: Number(body.clubId || 0),
          roomId: Number(body.roomId || 0),
          wallet: 0,
          agentId: 0,
          topAgentId: 0,
          accumulatedWin: 0,
          inRoom: false,
          hasJoined: false,
          authenticated: false,
          openHundredGame: Boolean(body.openHundredGame),
          accumulatedWinByKind: { GGL1: 0, GGL2: 0 },
          loginIdentity: sessions.identity(body),
          loginId: randomUUID(),
          socketId: randomUUID(),
          currency: "CNY",
        };
        try {
          if (!Number.isSafeInteger(session.userId) || session.userId <= 0)
            throw new Error("Invalid login user");
          session.loginAttempt =
            body.auxiliaryOnly === true ? 0 : await sessions.beginAttempt(session.userId);
          if (runtime.gateway?.validateToken) {
            const ok = await runtime.gateway.validateToken(
              body.userToken || body.token,
              session.userId,
            );
            if (!ok) {
              send(ws, PUSH.ROOM_LOGIN, {
                serverTime: Date.now(),
                clubId: 0,
                enableLog: false,
                opType: -1,
              });
              return;
            }
          }
          if (runtime.gateway?.getLoginData) {
            const profile = await runtime.gateway.getLoginData(session.userId);
            session.agentId = Number(profile?.agentId) || 0;
            session.clubId ||= Number(profile?.clubId || profile?.agentId) || 0;
            session.topAgentId = Number(profile?.topAgentId) || 0;
            session.currency = String(
              (profile?.currency as { symbol?: unknown } | null | undefined)?.symbol || "CNY",
            );
            if (profile?.userName) session.name = String(profile.userName);
            session.icon = profile?.icon ?? profile?.userIcon;
          }
          await runtime.wallet.load(session);
          const loginTable = runtime.registry.getTable(session.roomId, session.agentId);
          const loginConfig = runtime.findConfig(runtime.configs, session.roomId, 0);
          const loginType =
            Number(
              loginTable?.roomType ||
                (loginConfig &&
                  Number(loginConfig.state ?? 1) === 1 &&
                  Math.floor(session.roomId / 10000) === Number(loginConfig.game_room_config_id) &&
                  loginConfig.room_type),
            ) || 0;
          if (gameOf(loginType) && loginType !== 101) session.roomType = loginType;
          if (body.auxiliaryOnly === true || gameOf(loginType)?.kind === "hundred") {
            await hundredOwner(session.agentId);
            assertHundredAgentOwner(rawRuntime, session.agentId);
          }
          if (
            (runtime.config?.game_server_directory ||
              (runtime.config?.game_servers?.length as number) > 1) &&
            body.auxiliaryOnly !== true
          ) {
            if (loginTable?.roomType === 101 || gameOf(loginType)?.kind === "hundred") {
              // Match creates tournament tables before clients are admitted.
            } else {
              const type = Number(loginTable?.roomType || loginConfig?.room_type);
              const owner = gameServerForRoom(
                runtime.config as import("../../shared/types").ServiceConfig,
                { roomId: session.roomId, roomType: type, agentId: session.agentId },
              );
              if (
                (!(runtime.config!.game_server_directory && gameOf(type)?.kind === "normal") &&
                  owner.id !== gameServerSlot(runtime.config).id) ||
                (gameOf(type)?.kind === "normal" && !loginTable)
              )
                throw new Error("Room is not active on this game-server");
            }
          }
          session.authenticated = true;
          if (!(await sessions.accept(ws, session, order, body))) return;
          rememberSessionAuthToken(session, body.userToken || body.token);
          void runtime.sessionRenewal?.tick();
        } catch (err) {
          runtime.log.error("login wallet query failed", (err as { message?: unknown }).message);
          send(ws, PUSH.ROOM_LOGIN, {
            serverTime: Date.now(),
            clubId: 0,
            enableLog: false,
            opType: -1,
          });
          return;
        }
        send(ws, PUSH.ROOM_LOGIN, {
          serverTime: Date.now(),
          clubId: session.clubId,
          roomId: session.roomId,
          enableLog: false,
          opType: 0,
          exchangeRate: 1,
          playerClubId: session.clubId,
          isOpenQuickChange: false,
          openHundredGame: Boolean(body.openHundredGame),
        });
        runtime.log.info?.(
          `[game-server] room login uid=${session.userId} roomId=${session.roomId}`,
        );
        return;
      },
      Number(payload?.userId) || 0,
    );
  }
  return { login };
}

export function createMessageProcessor({
  runtime: rawRuntime,
  sessions,
  codec,
  SEND,
  PUSH,
  send,
  internalRoomPool,
  tournament,
  roomLogin,
  cashWallet,
  finishPendingJoin,
  processGameMessage,
}: MessageProcessingContext) {
  const runtime = rawRuntime as unknown as MessageRuntime;
  async function processMessage(ws: MessageSocket, data: unknown, receivedWindow = currentWagerWindow()): Promise<unknown> {
    if (sessions.socketState(ws).closed) return;
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
    if (raw[0] === 0x7b) {
      if (raw.length > 1024 * 1024) return;
      let body: unknown;
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        return;
      }
      if (
        (body as { type?: unknown } | null | undefined)?.type === "room-pool" &&
        raw.length <= 8192
      )
        await internalRoomPool(ws, body as import("./core/room/types").RoomQueryRequest);
      if ((body as { type?: unknown } | null | undefined)?.type === "tournament-control")
        await tournament.handle(ws, body);
      return;
    }
    const frame = codec.decodeFrame(data as import("./codec").FrameInput);
    if (!frame) {
      runtime.log.warn?.(
        "[game-server] drop undecoded frame",
        Buffer.isBuffer(data) ? data.length : typeof data,
      );
      return;
    }
    const { msgid, payload } = frame;
    markReceivedWager(msgid, payload, receivedWindow);
    runtime.log.info?.(
      `[game-server] << ${msgid}`,
      payload && typeof payload === "object" ? Object.keys(payload) : payload,
    );
    let session = runtime.registry.session(ws);
    if (session?.superseded) return;
    if (session?.roomClosing) return;
    if (session?.authenticated !== false && !(await sessions.verify(ws, session as ControlSession)))
      return;
    if (msgid === SEND.PING || msgid === SEND.ROOM_PING) {
      send(ws, msgid === SEND.ROOM_PING ? PUSH.ROOM_PING : PUSH.PING);
      return;
    }
    if (msgid === SEND.ROOM_LOGIN) return roomLogin.login(ws, payload, session);
    const pendingLogin = sessions.socketState(ws).loginTask;
    if (pendingLogin) {
      await pendingLogin;
      session = runtime.registry.session(ws);
    }
    if (!session) {
      return;
    }
    const currentSession = () =>
      runtime.registry.session(ws) === session &&
      session!.authenticated !== false &&
      !session!.superseded &&
      !sessions.socketState(ws).closed;
    if (!currentSession()) return;
    if (runtime.env === "prod") await cashWallet.refreshCarry(session);
    if (!currentSession()) return;
    while (session.roomJoinTask && msgid !== SEND.SEND_JOIN_ROOM) {
      await finishPendingJoin(session);
      if (!currentSession()) return;
    }
    if (!currentSession()) return;
    return processGameMessage(ws, msgid, payload, session, currentSession);
  }
  return { processMessage };
}

export function createRoomEntry({
  runtime: rawRuntime,
  SEND,
  PUSH,
  sessions,
  gameOf,
  ctxOf,
  lifecycle,
  fair,
  cashWallet,
  playerPanel,
  pool,
  ensureTable,
  expireRoom,
  finishPendingJoin,
  finishPendingLeave,
  rejectSeatedExit,
  leaveTable,
  sendLeaveResult,
  send,
  pushPoint,
  persist,
  processTableMessage,
}: RoomEntryContext) {
  const runtime = rawRuntime as unknown as RoomEntryRuntime;
  async function processRoomMessage(
    ws: MessageSocket,
    msgid: number,
    rawPayload: unknown,
    rawSession: import("./types").MessageSession,
    currentSession: () => boolean,
  ): Promise<unknown> {
    const payload = rawPayload as RoomEntryPayload,
      session = rawSession as RoomEntrySession;
    if (msgid === SEND.LOGIN_ROOM) {
      session.roomHydrating = false;
      let table = runtime.registry.getTable(session.roomId, session.agentId, session.gameId);
      // A foreground restore can send 2111 directly after 1105. Only an
      // existing offline seat may use this shortcut. Reuse all 2102 checks.
      if (session.inRoom === false && table?.kind === "normal" &&
          (!payload?.roomId || Number(payload.roomId) === table.roomId) &&
          table.members?.some((m) => m.uid === session.userId && m.disconnected && !m.bot)) {
        await processRoomMessage(ws, SEND.SEND_JOIN_ROOM, {
          roomId: table.roomId, roomType: table.roomType,
        }, rawSession, currentSession);
        if (!currentSession() || !session.inRoom) return;
        table = runtime.registry.getTable(session.roomId, session.agentId, session.gameId);
      }
      const game = table ? gameOf(table.roomType, table) : null;
      if (table && game) {
        await cashWallet.prepareEntry?.(session, table);
        if (!currentSession()) return;
        await game.afterRound?.(ctxOf(ws, session, table));
      }
      if (!currentSession()) return;
      if (table?.kind === "normal" && lifecycle.isExpired(table) && table.phase !== "playing") {
        await expireRoom(table);
        return;
      }
      if (table && game && session.inRoom !== false) {
        game!.onLoginRoom(ctxOf(ws, session, table, payload || {}));
        const code = fair.currentFairCode(table, session.userId);
        if (code) send(ws, PUSH.DZPK_PUSH_BLOCKCHAIN_NOTIFY, code);
      }
      return;
    }
    if (msgid === SEND.SEND_JOIN_ROOM) {
      await sessions.promote(ws, session);
      if (!currentSession()) return;
      while (session.roomJoinTask) {
        await finishPendingJoin(session);
        if (!currentSession()) return;
      }
      const joining = (async () => {
        const body = payload || {};
        const roomId = Number(body.roomId || session.roomId);
        const roomType = Number(body.roomType || 0);
        const source = runtime.registry.getTable(session.roomId, session.agentId, session.gameId);
        if (
          session.inRoom !== false &&
          source &&
          (Number(source.roomId) !== roomId ||
            (roomType && Number(source.roomType) !== roomType)) &&
          rejectSeatedExit(ws, session, source, gameOf(source.roomType, source))
        )
          return;
        const table = ensureTable(roomId, roomType, session.agentId) as RoomEntryTable | null;
        if (!table) {
          send(ws, PUSH.ROOM_DISSMISS, { roomId });
          return;
        }
        await cashWallet.prepareEntry?.(session, table);
        if (!currentSession()) return;
        let carryToken: string | undefined;
        if (
          table.kind === "normal" &&
          Number(table.roomType) !== 101 &&
          seatFundingOf(table) !== "wallet"
        ) {
          try {
            carryToken = (await cashWallet.checkCashEntry(session, table))?.token;
          } catch (error) {
            send(ws, 9999, { msgCode: 0, errorMsg: (error as { message?: unknown }).message });
            return;
          }
        }
        await gameOf(table.roomType, table)?.afterRound?.(ctxOf(ws, session, table));
        if (table.kind === "normal" && lifecycle.isExpired(table)) {
          await expireRoom(table);
          send(ws, PUSH.ROOM_DISSMISS, { roomId: table.roomId });
          return;
        }
        if (session.leaveTask) await finishPendingLeave(session);
        if (session.roomLeave)
          await leaveTable(
            ws,
            session,
            session.roomLeave.table,
            gameOf(session.roomLeave.table.roomType, session.roomLeave.table),
          );
        if (!currentSession()) return;
        const previous = runtime.registry.getTable(session.roomId, session.agentId, session.gameId);
        if (session.inRoom !== false && previous && previous !== table) {
          await leaveTable(ws, session, previous, gameOf(previous.roomType, previous));
        }
        if (!currentSession()) return;
        if (table.kind === "normal" && Number(table.roomType) !== 101 &&
            !resumeSeat(table as unknown as SeatDepartureTable, session, carryToken)) {
          send(ws, 9999, { msgCode: 0, errorMsg: "原座位账户不匹配或正在结算，请稍后重试" });
          return;
        }
        session.openHundredGame = Boolean(body.openHundredGame ?? session.openHundredGame);
        session.roomId = roomId;
        session.gameId = table.gameId;
        session.inRoom = true;
        session.hasJoined = true;
        session.roomHydrating = Boolean(body.changeRoom);
        table.standby = false;
        const game = gameOf(table.roomType, table);
        game!.onJoin(ctxOf(ws, session, table, body));
        playerPanel.syncRoomBots(table);
        if (!(await sessions.updateRoom(session, table))) {
          session.superseded = true;
          send(ws, PUSH.USER_LOGIN_KICKOUT);
          ws.close?.(1000, "Game session lease lost");
          return;
        }
        const code = fair.currentFairCode(table, session.userId);
        if (code) send(ws, PUSH.DZPK_PUSH_BLOCKCHAIN_NOTIFY, code);
        if (game!.kind === "normal" && Number(table.roomType) !== 101) {
          pool.expand();
          pushPoint(ws, session);
          await persist(session);
        }
      })();
      session.roomJoinTask = joining;
      const clear = () => {
        if (session.roomJoinTask === joining) delete session.roomJoinTask;
      };
      joining.then(clear, clear);
      await joining;
      return;
    }
    // An explicit exit is acknowledged directly, never via room broadcast:
    // inRoom=false intentionally stops subsequent room traffic to this socket.
    // Also recover clients whose earlier exit completed without its receipt.
    if (msgid === SEND.SEND_LEVEL_OUT && session.inRoom === false) {
      if (session.leaveTask) await finishPendingLeave(session);
      else if (session.roomLeave)
        await leaveTable(
          ws,
          session,
          session.roomLeave.table,
          gameOf(session.roomLeave.table.roomType, session.roomLeave.table),
        );
      else sendLeaveResult(ws, session);
      return;
    }
    return processTableMessage(ws, msgid, rawPayload, rawSession, currentSession);
  }
  return { processRoomMessage };
}

export function createTableMessages({
  quickChange,
  runtime: rawRuntime,
  SEND,
  PUSH,
  gameOf,
  ctxOf,
  tableIo,
  lifecycle,
  fair,
  cashWallet,
  playerPanel,
  seatView,
  pool,
  expireRoom,
  rejectSeatedExit,
  leaveTable,
  send,
  pushPoint,
  sendWalletPoint,
  persist,
}: TableMessageContext) {
  const runtime = rawRuntime as unknown as TableMessageRuntime;
  async function processTableMessage(
    ws: MessageSocket,
    msgid: number,
    rawPayload: unknown,
    rawSession: import("./types").MessageSession,
    currentSession: () => boolean,
  ): Promise<void> {
    const payload = rawPayload as import("./types").BusinessMessagePayload,
      session = rawSession as TableMessageSession;
    const table = runtime.registry.getTable(session.roomId, session.agentId, session.gameId);
    if (!table) {
      return;
    }
    if (session.inRoom === false) return;
    if (table.mtt?.fault) {
      send(ws, 9999, { msgCode: 503, errorMsg: "比赛异常，正在作废退款" });
      return;
    }
    if (runtime.env === "prod" && table.fairPersistence?.pending.size) {
      void fair.flushFairProof(table);
      send(ws, 9999, { msgCode: 503, errorMsg: "验牌数据保存中，请稍后重试" });
      return;
    }
    if (msgid !== SEND.SEND_LEVEL_OUT) {
      try {
        cashWallet.guardCashTable(table);
      } catch (error) {
        send(ws, 9999, { msgCode: 0, errorMsg: (error as TableMessageError).message });
        return;
      }
    }
    if (msgid === SEND.GGL_STATE) session.roomHydrating = false;
    const game = gameOf(table.roomType, table);
    if (
      [SEND.USER_INFO, SEND.USER_EMO, SEND.SEND_IM_USERREMARK, SEND.SEND_USER_CHAT].includes(msgid)
    ) {
      try {
        if (msgid === SEND.USER_INFO) {
          send(
            ws,
            PUSH.USER_INFO,
            await playerPanel.profile(session, table, Number(payload?.uid || session.userId)),
          );
        } else if (msgid === SEND.USER_EMO) {
          send(ws, PUSH.USER_EMO, await playerPanel.quota(session, table));
        } else if (msgid === SEND.SEND_IM_USERREMARK) {
          send(ws, PUSH.IM_USERREMARK_REQ, await playerPanel.remark(session, table, payload || {}));
        } else {
          const result = await playerPanel.gift(session, table, payload || {});
          tableIo(table as unknown as RoomState).broadcast(PUSH.USER_CHAT, result.message);
          send(ws, PUSH.USER_EMO, result.remaining);
        }
      } catch (error) {
        send(ws, 9999, {
          msgCode: (error as TableMessageError).status || 503,
          errorMsg: (error as TableMessageError).message,
        });
      }
      return;
    }
    await game!.afterRound?.(ctxOf(ws, session, table as unknown as RoomState));
    if (!currentSession()) return;
    if (table.kind === "normal" && lifecycle.isExpired(table) && table.phase !== "playing") {
      await expireRoom(table as unknown as RoomState);
      return;
    }
    if (msgid === SEND.SEND_LEVEL_OUT) {
      if (rejectSeatedExit(ws, session, table as unknown as RoomState, game)) return;
      await leaveTable(ws, session, table as unknown as RoomState, game);
      return;
    }
    if (msgid === SEND.SEARCH_MY_POINT) {
      pushPoint(ws, session);
      return;
    }
    if (msgid === SEND.SEND_GAME_SETTING) {
      send(ws, PUSH.DZPK_PUSH_GAME_SETTING, { result: true, type: Number(payload?.type || 0) });
      if (typeof game!.onLoginRoom === "function") {
        game!.onLoginRoom(ctxOf(ws, session, table as unknown as RoomState, payload || {}));
      }
      return;
    }
    if (quickChange && (msgid === SEND.QUICK_CHANGE_TABLE ||
        (msgid === SEND.COMMON_SWITCH_REQ && Number(payload?.setType) === 2))) {
      quickChange(ws, rawSession, table, msgid, Number(payload?.opType || 0));
      return;
    }
    if (msgid === SEND.COMMON_SWITCH_REQ) {
      send(ws, PUSH.COMMON_SWITCH_RES, {
        quickChangeState: false,
        globalQuickChangeClose: false,
        opType: Number(payload?.opType || 0),
        setType: Number(payload?.setType || 0),
        openType: 0,
      });
      return;
    }
    const request = seatView.restoreSeatRequest(
      table as unknown as RoomState,
      session,
      msgid,
      payload || {},
    ) as { roomId?: unknown };
    const messageTable =
      game!.kind === "hundred" && msgid === SEND.MB_ROOM_BET_REQ && Number(request?.roomId)
        ? runtime.registry.getTable(Number(request.roomId), session.agentId, session.gameId) ||
          table
        : table;
    const messageGame = game?.kind === "slots" ? game : gameOf(messageTable.roomType, messageTable) || game;
    const messageContext =
      messageTable === table
        ? ctxOf(ws, session, table as unknown as RoomState, request)
        : {
            ...ctxOf(ws, session, messageTable as unknown as RoomState, request),
            table: messageTable as unknown as RoomState,
          };
    const handled = await messageGame!.onMessage(messageContext, msgid, request);
    await messageGame!.afterRound?.(messageContext);
    if (table.kind === "normal" && lifecycle.isExpired(table) && table.phase !== "playing") {
      await expireRoom(table as unknown as RoomState);
    }
    if (handled && game!.kind === "normal") pool.expand();
    const nextStandReleased =
      msgid === SEND.SEND_NEXT_ROUND_STANDUP &&
      !table.members?.some((m) => m.uid === session.userId);
    if (
      handled &&
      ([SEND.GGL_BUY, SEND.GGL_PURCHASE, SEND.SEND_CARRY_SCORE, SEND.SEND_STANDUP].includes(
        msgid,
      ) ||
        nextStandReleased)
    ) {
      if (messageGame!.kind === "slots") sendWalletPoint(ws, session);
      else {
        pushPoint(ws, session);
        await persist(session);
      }
    }
  }

  return { processTableMessage };
}
