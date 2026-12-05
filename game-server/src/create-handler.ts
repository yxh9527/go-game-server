import type { GameRuntime, RoomConfig, RoomState, PlayerSession } from "../../shared/types";
import type { ControlSocket, DepartureTable, DepartureGame } from "./types";
import { randomUUID } from "node:crypto";
import { createGameReleases } from "./game-release";
import { createRoomTransport } from "./core/room/transport";

export async function createHandler(rawRuntime: GameRuntime) {
  const runtime = rawRuntime as unknown as import("./types").HandlerRuntime;
  const { loadGameRoutes, resolveRoomGameRoute } = await import("../../shared/rpc/game-routes");
  const financeRoutes = await loadGameRoutes(runtime);
  const codec = await import("./codec");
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
  } = await import("../../shared/game-server-routing");
  const { hundredOwner } = initializeHandlerRouting(runtime);
  const messages = await import("./messages");
  const catalog = await import("./games/catalog");
  const games = await catalog.loadGames();
  const releaseDirectory = runtime.env === "prod" ? process.env.GOGAME_GAME_RELEASES : undefined;
  const gameReleases = createGameReleases(games, {
    directory: releaseDirectory,
    runtime,
    load: globalThis.loadGameRelease,
    log: rawRuntime.log,
  });
  const { gameOf } = gameReleases;
  const refreshSlotRelease = releaseDirectory && globalThis.loadGameRelease ? gameReleases.refreshSlotRelease : undefined;
  await gameReleases.refresh();
  const fair = await import("./core/fair/fair-code");
  const lifecycle = await import("./core/room/lifecycle");
  const poolModule = await import("./core/room/pool");
  const features = await import("./core/room/features");
  const seatView = await import("./core/seat/view");
  const subscriptionsModule = await import("./core/hundred/subscriptions");
  const subscriptions = subscriptionsModule.createHundredSubscriptions(
    runtime,
    gameOf as unknown as import("./core/hundred/types").HundredSubscriptionGameLookup,
    tableIo,
    (cfg: RoomConfig) => resolveRoomGameRoute(financeRoutes, cfg),
  );
  const { createTournamentControl } = await import("./core/tournament/control");
  const tournament = await createTournamentControl(
    runtime,
    gameReleases.tournamentGame,
    tableIo as unknown as import("./core/tournament/types").TournamentGameIoOf,
  );
  const localHttp = runtime.env === "dev" ? await import("../../cache/game-server/http") : null;
  const { SEND, PUSH } = messages;
  const {
    createSessionControl,
    createRequestDispatcher,
    createRoomDeparture,
    createRoomLogin,
    createMessageProcessor,
    createRoomEntry,
    createTableMessages,
  } = await import("./session-control");
  const sessions = createSessionControl(runtime, {
    send,
    close: onClose,
    kickId: PUSH.USER_LOGIN_KICKOUT,
  });
  if (runtime.env === "prod" && runtime.config?.finance?.provider === "lottery") {
    const { createRoundFinance } = await import("./wallet/round-finance");
    runtime.wallet.configureLottery!(
      createRoundFinance(
        runtime.rpc!.common as unknown as import("./wallet/types").FinanceRpc,
        { routes: financeRoutes },
      ),
      runtime.config.finance.room_types,
      runtime,
    );
    const { createRpcScratchTickets } = await import("./core/scratch/rpc-tickets");
    runtime.scratchTickets = createRpcScratchTickets(
      runtime.rpc!.common as import("./core/scratch/types").ScratchRpcGateway,
      { routes: financeRoutes! },
    );
  }
  const pool = poolModule.createRoomPool(
    runtime,
    gameOf as unknown as import("./core/room/types").PoolGameLookup,
  );
  const { walletOf, hasCarry } = await import("./wallet/index");
  const cashWallet = walletOf({ wallet: runtime.wallet });
  const { installUserCenter } = await import("./core/history/user-center");
  const userCenter = installUserCenter(runtime);
  const { createPlayerPanel } = await import("./core/history/player-panel");
  const playerPanel = await createPlayerPanel(runtime, gameOf);
  const { createSmartBet } = await import("./core/hundred/smart-bet");
  const smartBet = createSmartBet(runtime, gameOf, tableIo);
  const { projectPlayerNotes } = await import("../../shared/player-panel");

  const roomTransport = createRoomTransport({
    runtime: runtime as unknown as import("./core/room/types").RoomTransportRuntime,
    PUSH,
    codec,
    seatView,
    fair,
    hundredContexts: subscriptionsModule.hundredContexts,
    projectPlayerNotes,
  });
  function send<TSocket extends ControlSocket>(ws: TSocket, msgid: number, payload?: unknown) {
    return roomTransport.send(
      ws as unknown as import("./core/room/types").RoomTransportSocket,
      msgid,
      payload,
    );
  }

  function tableIo(table: RoomState) {
    return roomTransport.tableIo(
      table as unknown as import("./core/room/types").RoomTransportTable,
    );
  }

  function ctxOf(
    ws: ControlSocket,
    session: PlayerSession,
    table: RoomState,
    body?: unknown,
  ): import("./core/game-types").GameContext<RoomState> & { ws: ControlSocket } {
    return {
      runtime,
      io: tableIo(table),
      send: send.bind(null, ws),
      ws,
      session,
      table,
      body: body as import("./core/game-types").GameContext["body"],
    };
  }

  function sendWalletPoint(ws: ControlSocket, session: PlayerSession) {
    return roomTransport.sendWalletPoint(
      ws as import("./core/room/types").RoomTransportSocket,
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
    gameOf: gameOf as unknown as import("./core/room/types").PoolGameLookup,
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
    body: import("./core/room/types").RoomAccessRequest = {},
  ) {
    return roomAccess.hundredTable(session, body) as RoomState | null;
  }

  function leaveHundred(session: PlayerSession) {
    return hundredRouting.leaveHundred(session);
  }

  // hall-to-game internal query uses JSON on the existing socket listener.
  // It never binds a room session and never uses invented client message IDs.
  const roomQuery = poolModule.createRoomQuery({
    runtime,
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
    ws: import("./core/room/types").RoomQuerySocket,
    body: import("./core/room/types").RoomQueryRequest,
  ) {
    return roomQuery.internalRoomPool(ws, body);
  }

  const roomExpiry = lifecycle.createRoomExpiry({
    runtime: runtime as unknown as import("./core/room/types").ExpiryRuntime,
    lifecycle,
    features,
    sessions,
    cashWallet,
    hasCarry,
    PUSH,
    pushPoint: sendWalletPoint,
    send,
    logGameServerFault:
      logGameServerFault as unknown as import("./core/room/types").RoomExpiryContext["logGameServerFault"],
  });
  function expireRoom(table: RoomState, now = Date.now()) {
    return roomExpiry.expireRoom(
      table as unknown as import("./core/room/types").ExpiryTable,
      now,
    );
  }

  const requestDispatcher = createRequestDispatcher({
    runtime: runtime as unknown as import("./types").RequestDispatchRuntime,
    sessions,
    codec,
    SEND,
    send,
    processMessage,
    closeSession,
  });
  function onMessage<TSocket extends import("./types").ControlSocket>(
    ws: TSocket,
    data: unknown,
  ) {
    return requestDispatcher.onMessage(ws, data);
  }

  function finishPendingJoin(session: PlayerSession) {
    return roomDeparture.finishPendingJoin(session);
  }
  const roomDeparture = createRoomDeparture({
    runtime: runtime as unknown as import("./types").DepartureRuntime,
    PUSH,
    sessions,
    gameOf,
    ctxOf,
    send,
    leaveHundred,
    pushPoint: sendWalletPoint,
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
  function processMessage(ws: ControlSocket, data: unknown, receivedWindow: number) {
    return messageProcessor.processMessage(
      ws as import("./types").MessageSocket,
      data,
      receivedWindow,
    );
  }

  const hundredRouting = subscriptionsModule.createHundredRouting({
    runtime,
    SEND,
    PUSH,
    gameOf,
    refreshSlotRelease,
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
    ws: import("./types").MessageSocket,
    msgid: number,
    payload: unknown,
    session: import("./types").MessageSession,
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
    pushPoint: sendWalletPoint,
    persist,
    processTableMessage,
  });

  const { createHandlerDisplay } = await import("./core/history/game-history");
  const handlerDisplay = createHandlerDisplay({
    runtime,
    SEND,
    PUSH,
    fair,
    roomEntry,
    send,
    localHttp,
  });
  function processRoomMessage(
    ws: import("./types").MessageSocket,
    msgid: number,
    payload: unknown,
    session: import("./types").MessageSession,
    currentSession: () => boolean,
  ) {
    return handlerDisplay.processRoomMessage(ws, msgid, payload, session, currentSession);
  }

  const tableMessages = createTableMessages({
    runtime,
    SEND,
    PUSH,
    gameOf,
    refreshSlotRelease,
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
    pushPoint: sendWalletPoint,
    sendWalletPoint,
    persist,
  });
  function processTableMessage(
    ws: import("./types").MessageSocket,
    msgid: number,
    payload: unknown,
    session: import("./types").MessageSession,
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
    ...(releaseDirectory && { gameReleases }),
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
    if (!onlyTable) void gameReleases.refresh();
    return roomTick.tick(
      onlyTable as unknown as import("./core/room/types").TickTable | undefined,
    );
  }

  function onClose<TSocket extends import("./types").ControlSocket>(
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
