import type { GameRuntime, RoomConfig, RoomState, PlayerSession } from "../../shared/types.ts";
import type { ControlSocket } from "./session-control-types.ts";
import type { DepartureTable, DepartureGame } from "./room-departure-types.ts";
import { rel } from "../../shared/hot-import.ts";
import { randomUUID } from "node:crypto";
import { installHotResolver } from "../../shared/hot-loader.ts";
import { installHotSourcePins } from "../../shared/hot-source-pins.ts";
installHotResolver();
installHotSourcePins();

export async function createHandler(rawRuntime: GameRuntime) {
  const runtime = rawRuntime as unknown as import("./handler-runtime-types.ts").HandlerRuntime;
  const v = runtime.hotVersion;
  if (runtime.env === "prod") {
    const { refreshDataAccess } = await rel<
      typeof import("../../shared/rpc/adapters/rpcAdapter.ts")
    >(import.meta.url, "../../shared/rpc/adapters/rpcAdapter.ts", v);
    await refreshDataAccess(runtime);
  }
  const { loadGameRoutes, resolveRoomGameRoute } = await rel<
    typeof import("../../shared/rpc/game-routes.ts")
  >(import.meta.url, "../../shared/rpc/game-routes.ts", v);
  const financeRoutes = await loadGameRoutes(runtime);
  if (runtime.env === "dev") {
    const localConfigs = await rel<{ refreshRoomConfigs(runtime: GameRuntime): Promise<void> }>(
      import.meta.url,
      "../../cache/rpc/room-configs.ts",
      v,
    );
    await localConfigs.refreshRoomConfigs(runtime);
  }
  const codec = await rel<typeof import("./codec.ts")>(import.meta.url, "./codec.ts", v);
  const {
    gameServerForRoom,
    gameServerSlot,
    logGameServerFault,
    hundredGameServerForAgent,
    assertHundredAgentOwner,
    canonicalHundredRows,
    canonicalHundredRoom,
    hundredMode,
    isHundredRoomType,
    publicGameServerDomain,
    initializeHandlerRouting,
  } = await rel<typeof import("../../shared/game-server-routing.ts")>(
    import.meta.url,
    "../../shared/game-server-routing.ts",
    v,
  );
  const { hundredOwner } = initializeHandlerRouting(runtime);
  const messages = await rel<typeof import("./messages.ts")>(import.meta.url, "./messages.ts", v);
  const catalog = await rel<typeof import("./games/catalog.ts")>(
    import.meta.url,
    "./games/catalog.ts",
    v,
  );
  const holdemEngine = await rel<typeof import("./games/holdem/engine.ts")>(
    import.meta.url,
    "./games/holdem/engine.ts",
    v,
  );
  const zjhEngine = await rel<typeof import("./games/zjh/engine.ts")>(
    import.meta.url,
    "./games/zjh/engine.ts",
    v,
  );
  const sgayEngine = await rel<typeof import("./games/sgay/engine.ts")>(
    import.meta.url,
    "./games/sgay/engine.ts",
    v,
  );
  const mahjongEngine = await rel<typeof import("./games/mahjong/engine.ts")>(
    import.meta.url,
    "./games/mahjong/engine.ts",
    v,
  );
  const games = await catalog.loadGames(v);
  const fair = await rel<typeof import("./core/fair-code.ts")>(
    import.meta.url,
    "./core/fair-code.ts",
    v,
  );
  const lifecycle = await rel<typeof import("./core/room-lifecycle.ts")>(
    import.meta.url,
    "./core/room-lifecycle.ts",
    v,
  );
  const poolModule = await rel<typeof import("./core/room-pool.ts")>(
    import.meta.url,
    "./core/room-pool.ts",
    v,
  );
  const features = await rel<typeof import("./core/room-features.ts")>(
    import.meta.url,
    "./core/room-features.ts",
    v,
  );
  const seatView = await rel<typeof import("./core/seat-view.ts")>(
    import.meta.url,
    "./core/seat-view.ts",
    v,
  );
  const subscriptionsModule = await rel<typeof import("./core/hundred-subscriptions.ts")>(
    import.meta.url,
    "./core/hundred-subscriptions.ts",
    v,
  );
  const subscriptions = subscriptionsModule.createHundredSubscriptions(
    runtime,
    gameOf as unknown as import("./core/hundred-subscription-types.ts").HundredSubscriptionGameLookup,
    tableIo,
    (cfg: RoomConfig) => resolveRoomGameRoute(financeRoutes, cfg),
  );
  const { createTournamentControl } = await rel<typeof import("./core/tournament.ts")>(
    import.meta.url,
    "./core/tournament.ts",
    v,
  );
  const tournament = await createTournamentControl(
    runtime,
    gameOf as unknown as Parameters<typeof createTournamentControl>[1],
    tableIo as unknown as import("./core/tournament-types.ts").TournamentGameIoOf,
  );
  const localHttp =
    runtime.env === "dev"
      ? await rel<import("./core/handler-display-types.ts").DevelopmentHttpExports>(
          import.meta.url,
          "../../cache/game-server/http.ts",
          v,
        )
      : null;
  const { SEND, PUSH } = messages;
  // The RPC adapter may predate this hot update; attach the coordination store
  // to its resident bus without replacing the bus or restarting connections.
  if (runtime.bus) {
    const { upgradeGameSessionStore } = await rel<
      typeof import("../../shared/rpc/game-session-store.ts")
    >(import.meta.url, "../../shared/rpc/game-session-store.ts", v);
    await upgradeGameSessionStore({ runtime, rel, metaUrl: import.meta.url, v });
  }
  const {
    createSessionControl,
    createRequestDispatcher,
    createRoomDeparture,
    createRoomLogin,
    createMessageProcessor,
    createRoomEntry,
    createTableMessages,
  } = await rel<typeof import("./session-control.ts")>(import.meta.url, "./session-control.ts", v);
  const sessions = createSessionControl(runtime, {
    send,
    close: onClose,
    kickId: PUSH.USER_LOGIN_KICKOUT,
  });
  if (runtime.rpc?.common && runtime.wallet) {
    const { createRpcWallet } = await rel<typeof import("./wallet/rpcWallet.ts")>(
      import.meta.url,
      "./wallet/rpcWallet.ts",
      v,
    );
    Object.defineProperties(
      runtime.wallet,
      Object.getOwnPropertyDescriptors(
        createRpcWallet(runtime.rpc as unknown as import("./wallet/types.ts").WalletRpc),
      ),
    );
  }
  if (runtime.env === "prod" && runtime.config?.finance?.provider === "lottery") {
    const { createRoundFinance } = await rel<typeof import("./wallet/round-finance.ts")>(
      import.meta.url,
      "./wallet/round-finance.ts",
      v,
    );
    runtime.wallet.configureLottery!(
      createRoundFinance(
        runtime.rpc!.common as unknown as import("./wallet/round-types.ts").FinanceRpc,
        { routes: financeRoutes },
      ),
      runtime.config.finance.room_types,
      runtime,
    );
    const { createRpcScratchTickets } = await rel<typeof import("./games/ggl-core/rpc-tickets.ts")>(
      import.meta.url,
      "./games/ggl-core/rpc-tickets.ts",
      v,
    );
    runtime.scratchTickets = createRpcScratchTickets(
      runtime.rpc!.common as import("./games/ggl-core/rpc-ticket-types.ts").ScratchRpcGateway,
      { routes: financeRoutes! },
    );
  }
  const pool = poolModule.createRoomPool(
    runtime,
    gameOf as unknown as import("./core/room-pool-types.ts").PoolGameLookup,
  );
  const { walletOf, hasCarry } = await rel<typeof import("./wallet/index.ts")>(
    import.meta.url,
    "./wallet/index.ts",
    v,
  );
  const cashWallet = walletOf({ wallet: runtime.wallet });
  const { installUserCenter } = await rel<typeof import("./core/user-center.ts")>(
    import.meta.url,
    "./core/user-center.ts",
    v,
  );
  const legacyCenter =
    runtime.env === "dev"
      ? await rel<import("./core/user-center-report-types.ts").LegacyReportExports>(
          import.meta.url,
          "../../cache/game-server/user-center.ts",
          v,
        )
      : null;
  const userCenter = installUserCenter(runtime, legacyCenter?.legacyUserCenterRecords);
  const { createPlayerPanel } = await rel<typeof import("./core/player-panel.ts")>(
    import.meta.url,
    "./core/player-panel.ts",
    v,
  );
  const playerPanel = await createPlayerPanel(runtime);
  const { createSmartBet } = await rel<typeof import("./core/smart-bet.ts")>(
    import.meta.url,
    "./core/smart-bet.ts",
    v,
  );
  const smartBet = createSmartBet(
    runtime,
    gameOf as unknown as import("./core/smart-bet-types.ts").SmartGameOf,
    tableIo as unknown as Parameters<typeof createSmartBet>[2],
  );
  const { projectPlayerNotes } = await rel<typeof import("../../shared/player-panel.ts")>(
    import.meta.url,
    "../../shared/player-panel.ts",
    v,
  );
  catalog.adoptGameRooms({ runtime, gameOf, playerPanel, features });

  function gameOf(roomType: unknown) {
    return catalog.gameOf(games, roomType);
  }

  const roomTransport = subscriptionsModule.createRoomTransport({
    runtime: runtime as unknown as import("./core/room-transport-types.ts").RoomTransportRuntime,
    PUSH,
    codec,
    seatView,
    fair,
    subscriptionsModule,
    projectPlayerNotes,
  });
  function send<TSocket extends ControlSocket>(ws: TSocket, msgid: number, payload?: unknown) {
    return roomTransport.send(
      ws as unknown as import("./core/room-transport-types.ts").RoomTransportSocket,
      msgid,
      payload,
    );
  }

  function tableIo(table: RoomState) {
    return roomTransport.tableIo(
      table as unknown as import("./core/room-transport-types.ts").RoomTransportTable,
    );
  }

  function ctxOf(
    ws: ControlSocket,
    session: PlayerSession,
    table: RoomState,
    body?: unknown,
  ): import("./core/game-types.ts").GameContext<RoomState> & { ws: ControlSocket } {
    return {
      runtime,
      io: tableIo(table),
      send: send.bind(null, ws),
      ws,
      session,
      table,
      body: body as import("./core/game-types.ts").GameContext["body"],
    };
  }

  function pushPoint(ws: ControlSocket, session: PlayerSession) {
    return roomTransport.pushPoint(
      ws as import("./core/room-transport-types.ts").RoomTransportSocket,
      session,
    );
  }

  function sendWalletPoint(ws: ControlSocket, session: PlayerSession) {
    return roomTransport.sendWalletPoint(
      ws as import("./core/room-transport-types.ts").RoomTransportSocket,
      session,
    );
  }

  async function persist(session: PlayerSession) {
    try {
      await runtime.wallet.persist(session);
    } catch (err) {
      logGameServerFault(runtime, err, {
        event: "save-score-failed",
        session,
        table: runtime.registry.getTable(session.roomId as number, session.agentId, session.gameId),
      });
    }
  }

  const roomAccess = poolModule.createRoomAccess({
    runtime,
    gameOf: gameOf as unknown as import("./core/room-pool-types.ts").PoolGameLookup,
    pool,
    financeRoutes,
    gameServerForRoom,
    gameServerSlot,
    assertHundredAgentOwner,
    canonicalHundredRoom,
    canonicalHundredRows,
    resolveRoomGameRoute,
  });
  function ensureTable(roomId: number, roomType: number | undefined, agentId = 0) {
    return roomAccess.ensureTable(roomId, roomType, agentId) as RoomState | null;
  }
  function registeredHundredGame(session: PlayerSession) {
    return roomAccess.registeredHundredGame(session);
  }
  function hundredTable(
    session: PlayerSession,
    body: import("./core/room-access-types.ts").RoomAccessRequest = {},
  ) {
    return roomAccess.hundredTable(session, body) as RoomState | null;
  }

  function leaveHundred(ws: ControlSocket, session: PlayerSession) {
    return hundredRouting.leaveHundred(
      ws as import("./message-processing-types.ts").MessageSocket,
      session,
    );
  }

  // hall-to-game internal query uses JSON on the existing socket listener.
  // It never binds a room session and never uses invented client message IDs.
  const roomQuery = poolModule.createRoomQuery({
    runtime,
    v,
    rel,
    gameOf,
    pool,
    financeRoutes,
    gameServerSlot,
    assertHundredAgentOwner,
    resolveRoomGameRoute,
    hundredOwner,
    publicGameServerDomain,
    smartBet,
    playerPanel,
    fair,
    cashWallet,
    userCenter,
  });
  function internalRoomPool(
    ws: import("./core/room-query-types.ts").RoomQuerySocket,
    body: import("./core/room-query-types.ts").RoomQueryRequest,
  ) {
    return roomQuery.internalRoomPool(ws, body);
  }

  const roomExpiry = lifecycle.createRoomExpiry({
    runtime: runtime as unknown as import("./core/room-expiry-types.ts").ExpiryRuntime,
    lifecycle,
    features,
    sessions,
    cashWallet,
    hasCarry,
    PUSH,
    pushPoint,
    send,
    logGameServerFault:
      logGameServerFault as unknown as import("./core/room-expiry-types.ts").RoomExpiryContext["logGameServerFault"],
  });
  function expireRoom(table: RoomState, now = Date.now()) {
    return roomExpiry.expireRoom(
      table as unknown as import("./core/room-expiry-types.ts").ExpiryTable,
      now,
    );
  }

  const requestDispatcher = createRequestDispatcher({
    runtime: runtime as unknown as import("./request-dispatch-types.ts").RequestDispatchRuntime,
    sessions,
    codec,
    SEND,
    send,
    processMessage,
    closeSession,
  });
  function onMessage<TSocket extends import("./session-control-types.ts").ControlSocket>(
    ws: TSocket,
    data: unknown,
  ) {
    return requestDispatcher.onMessage(ws, data);
  }

  function finishPendingJoin(session: PlayerSession) {
    return roomDeparture.finishPendingJoin(session);
  }
  const roomDeparture = createRoomDeparture({
    runtime: runtime as unknown as import("./room-departure-types.ts").DepartureRuntime,
    PUSH,
    sessions,
    gameOf,
    ctxOf,
    send,
    leaveHundred,
    pushPoint,
    persist,
  });
  const leaveTaskStatus = roomDeparture.leaveTaskStatus;
  function finishPendingLeave(session: PlayerSession) {
    return roomDeparture.finishPendingLeave(session);
  }

  const roomLogin = createRoomLogin({
    runtime,
    sessions,
    gameOf,
    hundredOwner,
    assertHundredAgentOwner,
    gameServerForRoom,
    gameServerSlot,
    PUSH,
    send,
  });

  const messageProcessor = createMessageProcessor({
    runtime,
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
  });
  function processMessage(ws: ControlSocket, data: unknown) {
    return messageProcessor.processMessage(
      ws as import("./message-processing-types.ts").MessageSocket,
      data,
    );
  }

  const hundredRouting = subscriptionsModule.createHundredRouting({
    runtime,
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
  });
  function processGameMessage(
    ws: import("./message-processing-types.ts").MessageSocket,
    msgid: number,
    payload: unknown,
    session: import("./message-processing-types.ts").MessageSession,
    currentSession: () => boolean,
  ) {
    return hundredRouting.processGameMessage(ws, msgid, payload, session, currentSession);
  }

  const roomEntry = createRoomEntry({
    runtime,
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
  });

  const { createHandlerDisplay } = await rel<typeof import("./core/game-history.ts")>(
    import.meta.url,
    "./core/game-history.ts",
    v,
  );
  const handlerDisplay = createHandlerDisplay({
    runtime,
    SEND,
    PUSH,
    fair,
    roomEntry,
    send,
    holdemEngine,
    zjhEngine,
    sgayEngine,
    mahjongEngine,
    localHttp,
  });
  function processRoomMessage(
    ws: import("./message-processing-types.ts").MessageSocket,
    msgid: number,
    payload: unknown,
    session: import("./message-processing-types.ts").MessageSession,
    currentSession: () => boolean,
  ) {
    return handlerDisplay.processRoomMessage(ws, msgid, payload, session, currentSession);
  }

  const tableMessages = createTableMessages({
    runtime,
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
  });
  function processTableMessage(
    ws: import("./message-processing-types.ts").MessageSocket,
    msgid: number,
    payload: unknown,
    session: import("./message-processing-types.ts").MessageSession,
    currentSession: () => boolean,
  ) {
    return tableMessages.processTableMessage(ws, msgid, payload, session, currentSession);
  }

  function sendLeaveResult(ws: ControlSocket, session: PlayerSession, roomId = session.roomId) {
    return roomDeparture.sendLeaveResult(ws, session, roomId);
  }

  function rejectSeatedExit(
    ws: ControlSocket,
    session: PlayerSession,
    table: RoomState,
    game: DepartureGame | null | undefined,
  ) {
    return roomDeparture.rejectSeatedExit(ws, session, table as unknown as DepartureTable, game);
  }

  function leaveTable(
    ws: ControlSocket,
    session: PlayerSession,
    table: RoomState,
    game: DepartureGame,
  ) {
    return roomDeparture.leaveTable(ws, session, table as unknown as DepartureTable, game);
  }

  const roomTick = lifecycle.createRoomTick({
    runtime,
    tournament,
    userCenter,
    smartBet,
    sessions,
    leaveTaskStatus,
    finishPendingLeave,
    leaveTable,
    gameOf,
    tableIo,
    lifecycle,
    fair,
    cashWallet,
    playerPanel,
    expireRoom,
    pool,
    logGameServerFault,
  });
  function tick(onlyTable?: RoomState) {
    return roomTick.tick(
      onlyTable as unknown as import("./core/room-tick-types.ts").TickTable | undefined,
    );
  }

  function onClose<TSocket extends import("./session-control-types.ts").ControlSocket>(
    ws: TSocket,
  ) {
    return requestDispatcher.onClose(ws);
  }

  function closeSession(ws: ControlSocket) {
    return roomDeparture.closeSession(ws);
  }

  function getDevHoldemRecordDetail(
    roomId: number,
    inningNum: number,
    userId?: number,
    agentId?: number,
  ) {
    return handlerDisplay.getDevHoldemRecordDetail(roomId, inningNum, userId, agentId);
  }

  return {
    onMessage,
    tick,
    onClose,
    games,
    getDevHoldemRecordDetail,
    handleLocalRequest: (
      req: import("node:http").IncomingMessage,
      res: import("node:http").ServerResponse,
    ) => handlerDisplay.handleLocalRequest(req, res),
  };
}
