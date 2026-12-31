import type { GameRuntime, RoomConfig, RoomState, PlayerSession } from "../../shared/types";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { GameContext } from "./core/game-types";
import type { HundredSubscriptionGameLookup } from "./core/hundred/types";
import type {
  ExpiryRuntime,
  ExpiryTable,
  PoolGameLookup,
  RoomAccessRequest,
  RoomExpiryContext,
  RoomQueryRequest,
  RoomQuerySocket,
  RoomTransportRuntime,
  RoomTransportSocket,
  RoomTransportTable,
  TickTable,
} from "./core/room/types";
import type { ScratchRpcGateway } from "./core/scratch/types";
import type { TournamentGameIoOf } from "./core/tournament/types";
import type {
  ControlSocket,
  DepartureTable,
  DepartureGame,
  DepartureRuntime,
  HandlerRuntime,
  MessageSession,
  MessageSocket,
  RequestDispatchRuntime,
} from "./types";
import type { FinanceRpc } from "./wallet/types";
import {
  gameServerForRoom,
  gameServerSlot,
  logGameServerFault,
  assertHundredAgentOwner,
  canonicalHundredRows,
  canonicalHundredRoom,
  publicGameServerDomain,
  initializeHandlerRouting,
} from "../../shared/game-server-routing";
import { projectPlayerNotes } from "../../shared/player-panel";
import { loadGameRoutes, resolveRoomGameRoute } from "../../shared/rpc/game-routes";
import * as codec from "./codec";
import * as fair from "./core/fair/fair-code";
import { createHandlerDisplay } from "./core/history/game-history";
import { createPlayerPanel } from "./core/history/player-panel";
import { installUserCenter } from "./core/history/user-center";
import { createSmartBet } from "./core/hundred/smart-bet";
import {
  createHundredRouting,
  createHundredSubscriptions,
  hundredContexts,
} from "./core/hundred/subscriptions";
import * as features from "./core/room/features";
import * as lifecycle from "./core/room/lifecycle";
import { createRoomAccess, createRoomPool, createRoomQuery } from "./core/room/pool";
import { createRoomTransport } from "./core/room/transport";
import { createRpcScratchTickets } from "./core/scratch/rpc-tickets";
import * as seatView from "./core/seat/view";
import { createQuickChange } from "./core/seat/quick-change";
import { createTournamentControl } from "./core/tournament/control";
import { createGameReleases } from "./game-release";
import { loadGames } from "./games/catalog";
import { PUSH, SEND } from "./messages";
import {
  createSessionControl,
  createRequestDispatcher,
  createRoomDeparture,
  createRoomLogin,
  createMessageProcessor,
  createRoomEntry,
  createTableMessages,
} from "./session-control";
import { walletOf, hasCarry } from "./wallet/index";
import { createRoundFinance } from "./wallet/round-finance";

export async function createHandler(rawRuntime: GameRuntime) {
  const runtime = rawRuntime as unknown as HandlerRuntime;
  const financeRoutes = await loadGameRoutes(runtime);
  const { hundredOwner } = initializeHandlerRouting(runtime);
  const games = loadGames();
  const gameReleases = createGameReleases(games, { runtime, log: rawRuntime.log });
  const { gameOf } = gameReleases;
  const subscriptions = createHundredSubscriptions(
    runtime,
    gameOf as unknown as HundredSubscriptionGameLookup,
    tableIo,
    (cfg: RoomConfig) => resolveRoomGameRoute(financeRoutes, cfg),
  );
  const tournament = await createTournamentControl(
    runtime,
    gameReleases.tournamentGame,
    tableIo as unknown as TournamentGameIoOf,
  );
  // Production deployments omit the development HTTP handlers under cache/.
  const localHttp = runtime.env === "dev" ? await import("../../cache/game-server/http") : null;
  const sessions = createSessionControl(runtime, {
    send,
    close: onClose,
    kickId: PUSH.USER_LOGIN_KICKOUT,
  });
  if (runtime.env === "prod" && runtime.config?.finance?.provider === "lottery") {
    runtime.wallet.configureLottery!(
      createRoundFinance(runtime.rpc!.common as unknown as FinanceRpc, { routes: financeRoutes }),
      runtime.config.finance.room_types,
      runtime,
    );
    runtime.scratchTickets = createRpcScratchTickets(
      runtime.rpc!.common as ScratchRpcGateway,
      { routes: financeRoutes! },
    );
  }
  const pool = createRoomPool(runtime, gameOf as unknown as PoolGameLookup);
  const cashWallet = walletOf({ wallet: runtime.wallet });
  const userCenter = installUserCenter(runtime);
  const playerPanel = await createPlayerPanel(runtime, gameOf);
  const smartBet = createSmartBet(runtime, gameOf, tableIo);

  const roomTransport = createRoomTransport({
    runtime: runtime as unknown as RoomTransportRuntime,
    PUSH,
    codec,
    seatView,
    fair,
    hundredContexts,
    projectPlayerNotes,
  });
  function send<TSocket extends ControlSocket>(ws: TSocket, msgid: number, payload?: unknown) {
    return roomTransport.send(ws as unknown as RoomTransportSocket, msgid, payload);
  }

  function tableIo(table: RoomState) {
    return roomTransport.tableIo(table as unknown as RoomTransportTable);
  }

  function ctxOf(
    ws: ControlSocket,
    session: PlayerSession,
    table: RoomState,
    body?: unknown,
  ): GameContext<RoomState> & { ws: ControlSocket } {
    return {
      runtime,
      io: tableIo(table),
      send: send.bind(null, ws),
      ws,
      session,
      table,
      body: body as GameContext["body"],
    };
  }

  function sendWalletPoint(ws: ControlSocket, session: PlayerSession) {
    return roomTransport.sendWalletPoint(ws as RoomTransportSocket, session);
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

  const roomAccess = createRoomAccess({
    runtime,
    gameOf: gameOf as unknown as PoolGameLookup,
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
  function hundredTable(session: PlayerSession, body: RoomAccessRequest = {}) {
    return roomAccess.hundredTable(session, body) as RoomState | null;
  }

  function leaveHundred(session: PlayerSession) {
    return hundredRouting.leaveHundred(session);
  }

  // hall-to-game internal query uses JSON on the existing socket listener.
  // It never binds a room session and never uses invented client message IDs.
  const roomQuery = createRoomQuery({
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
  function internalRoomPool(ws: RoomQuerySocket, body: RoomQueryRequest) {
    return roomQuery.internalRoomPool(ws, body);
  }

  const roomExpiry = lifecycle.createRoomExpiry({
    runtime: runtime as unknown as ExpiryRuntime,
    lifecycle,
    features,
    sessions,
    cashWallet,
    hasCarry,
    PUSH,
    pushPoint: sendWalletPoint,
    send,
    logGameServerFault: logGameServerFault as unknown as RoomExpiryContext["logGameServerFault"],
  });
  function expireRoom(table: RoomState, now = Date.now()) {
    return roomExpiry.expireRoom(table as unknown as ExpiryTable, now);
  }

  const requestDispatcher = createRequestDispatcher({
    runtime: runtime as unknown as RequestDispatchRuntime,
    sessions,
    codec,
    SEND,
    send,
    processMessage,
    closeSession,
  });
  function onMessage<TSocket extends ControlSocket>(ws: TSocket, data: unknown) {
    return requestDispatcher.onMessage(ws, data).then(async (result) => {
      await quickChange.flush(ws);
      return result;
    });
  }

  function finishPendingJoin(session: PlayerSession) {
    return roomDeparture.finishPendingJoin(session);
  }
  const roomDeparture = createRoomDeparture({
    runtime: runtime as unknown as DepartureRuntime,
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
    return messageProcessor.processMessage(ws as MessageSocket, data, receivedWindow);
  }

  const hundredRouting = createHundredRouting({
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
    ws: MessageSocket,
    msgid: number,
    payload: unknown,
    session: MessageSession,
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
    ws: MessageSocket,
    msgid: number,
    payload: unknown,
    session: MessageSession,
    currentSession: () => boolean,
  ) {
    return handlerDisplay.processRoomMessage(ws, msgid, payload, session, currentSession);
  }

  const quickChange = createQuickChange({
    runtime, pool, sessions, gameOf, ctxOf, send, sendWalletPoint, wallet: cashWallet,
  });
  const tableMessages = createTableMessages({
    quickChange: quickChange.request,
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
    pushPoint: sendWalletPoint,
    sendWalletPoint,
    persist,
  });
  function processTableMessage(
    ws: MessageSocket,
    msgid: number,
    payload: unknown,
    session: MessageSession,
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
    ...(runtime.env === "prod" && { gameReleases }),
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
    const task = roomTick.tick(onlyTable as unknown as TickTable | undefined);
    if (!quickChange.hasPending()) return task;
    return Promise.resolve(task).then(async (result) => {
      await quickChange.flush();
      return result;
    });
  }

  function onClose<TSocket extends ControlSocket>(ws: TSocket) {
    quickChange.cancel(ws);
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
    drainHistory: userCenter.drain,
    onClose,
    games,
    getDevHoldemRecordDetail,
    handleLocalRequest: (req: IncomingMessage, res: ServerResponse) =>
      handlerDisplay.handleLocalRequest(req, res),
  };
}
