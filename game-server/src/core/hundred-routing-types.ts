import type {
  GameKind,
  GameRuntime,
  RoomConfig,
  RoomState,
  PlayerSession,
} from "../../../shared/types.ts";
import type {
  HundredSubscriptionSession,
  HundredSubscriptionTable,
  HundredSubscriptionRequest,
} from "./hundred-subscription-types.ts";
import type { MessageSession, MessageSocket } from "../message-processing-types.ts";
import type { GameContext } from "./game-types.ts";

export interface HundredRoutingSession extends HundredSubscriptionSession {
  roomId?: number;
  gameId?: string;
  inRoom?: boolean;
  roomHydrating?: boolean;
  wallet?: number;
}
export interface HundredRoutingPayload extends HundredSubscriptionRequest, Record<string, unknown> {
  roomId?: unknown;
  gameRoomId?: unknown;
  faceValue?: unknown;
}
/** Capabilities are supplied by the original selected game for each branch. */
export interface HundredRoutingGame {
  kind: GameKind;
  siblingRoomPayload?(table: RoomState): unknown;
  multiRoomSnapshot?(table: RoomState, session: PlayerSession): unknown;
  enterSnapshot?(table: RoomState, session: PlayerSession): unknown;
  placeBet?(context: GameContext<RoomState>, body: unknown, responseId: number): unknown;
  multiBet?(context: GameContext<RoomState>, body: unknown): unknown;
  onMessage?(context: GameContext<RoomState>, messageId: number, body: unknown): unknown;
}
export interface HundredRoutingRuntime {
  configs: RoomConfig[];
  registry: {
    getTable(
      roomId: number | undefined,
      agentId?: number,
      gameId?: string,
    ): HundredSubscriptionTable | null;
  };
}
export interface HundredRoutingContext {
  runtime: GameRuntime;
  SEND: typeof import("../messages.ts").SEND;
  PUSH: typeof import("../messages.ts").PUSH;
  gameOf(roomType: unknown): HundredRoutingGame | null | undefined;
  subscriptions: ReturnType<typeof import("./hundred-subscriptions.ts").createHundredSubscriptions>;
  hundredOwner(agentId: number | undefined): unknown | PromiseLike<unknown>;
  assertHundredAgentOwner: typeof import("../../../shared/game-server-routing.ts").assertHundredAgentOwner;
  registeredHundredGame(session: HundredRoutingSession): boolean;
  hundredTable(session: HundredRoutingSession, body: HundredRoutingPayload): RoomState | null;
  ctxOf(
    socket: MessageSocket,
    session: HundredRoutingSession,
    table: RoomState,
    body?: unknown,
  ): GameContext<RoomState>;
  send(socket: MessageSocket, messageId: number, payload?: unknown): unknown;
  sendWalletPoint(socket: MessageSocket, session: HundredRoutingSession): unknown;
  processRoomMessage(
    socket: MessageSocket,
    messageId: number,
    payload: unknown,
    session: MessageSession,
    currentSession: () => boolean,
  ): unknown;
}
