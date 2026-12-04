import type {
  RoomStatsTable,
  RoomPerson,
  RoomClosure,
  RoomClosurePayout,
  RoomClosingSession,
  RobotClock,
} from "./room-types.ts";
import type { ControlSocket } from "../session-control-types.ts";

export interface ExpirySession extends RoomClosingSession {
  roomId?: number;
  gameId?: string;
}
export interface ExpiryPayout extends RoomClosurePayout {
  session?: ExpirySession;
}
export interface ExpiryClosure extends RoomClosure {
  payouts: Map<number, ExpiryPayout>;
  sessions?: [ControlSocket, ExpirySession][];
}
export interface ExpiryTable extends RoomStatsTable {
  roomId: number;
  gameId: string;
  members: RoomPerson[];
  closure?: ExpiryClosure;
  closureTask?: Promise<void>;
  history?: unknown[];
  playerPanelHands?: Map<unknown, unknown>;
  playerPanelBots?: Map<unknown, unknown>;
  fairCodes?: Map<unknown, unknown>;
  robotTraffic?: { nextCheckAt: number; profiles: Map<unknown, RobotClock> };
}
export interface ExpiryRuntime {
  registry: {
    sessions: Map<ControlSocket, ExpirySession>;
    getTable(roomId: number, agentId?: number, gameId?: string): unknown;
    removeTable(roomId: number, agentId?: number, gameId?: string): unknown;
  };
  wallet: {
    load(session: ExpirySession): unknown;
    credit?(session: ExpirySession, amount: number, meta: { operation: ExpiryPayout }): unknown;
    persist(session: ExpirySession): unknown;
  };
}
export interface RoomExpiryContext {
  runtime: ExpiryRuntime;
  lifecycle: Pick<typeof import("./room-lifecycle.ts"), "prepareClosure">;
  features: Pick<typeof import("./room-features.ts"), "recordCarryOut">;
  sessions: { updateRoom(session: ExpirySession, table: ExpiryTable): unknown };
  cashWallet: Pick<import("../wallet/types.ts").CarryMethods, "releaseCarry">;
  hasCarry: typeof import("../wallet/index.ts").hasCarry;
  PUSH: Pick<typeof import("../messages.ts").PUSH, "ROOM_DISSMISS">;
  pushPoint(socket: ControlSocket, session: ExpirySession): unknown;
  send(socket: ControlSocket, messageId: number, payload?: unknown): unknown;
  logGameServerFault(
    runtime: ExpiryRuntime,
    error: unknown,
    options: { event: string; table: ExpiryTable },
  ): unknown;
}
