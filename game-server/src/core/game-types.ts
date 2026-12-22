import type {
  GameTable,
  GameSession,
  GameRuntime,
  PlayerSession,
  RoomConfig,
  GameDefinition,
  GameKind,
  Logger,
} from "../../../shared/types";
import type { WireValue } from "../../../shared/wire-value";

export type GameTask = void | boolean | Promise<unknown>;
/** Only the metadata created by GameBase, before a concrete game adds state. */
export interface GameTableSeed {
  roomId: number;
  roomType: number;
  gameId: string;
  kind: GameKind;
  cfg: RoomConfig;
  config: GameDefinition;
}
export interface GameSend {
  (messageId: number, payload?: unknown): void;
}
export interface TableIO {
  env?: string;
  log?: Logger;
  writeFairProof?: import("./fair/types").FairIO["writeFairProof"];
  broadcast(messageId: number, payload?: unknown): void;
  sendUser(userId: number, messageId: number, payload?: unknown): void;
  send(socket: object, messageId: number, payload?: unknown): void;
  forEachPlayer(visit: (session: GameSession) => void): void;
  prepareRoundSeats?(info: unknown): void;
  sessionFor?(userId: number): PlayerSession | undefined;
  wallet?: unknown;
}
/** Timer/settlement work can run without a player connection. */
export interface TableContext<T extends object = GameTable> {
  table: T;
  session?: PlayerSession;
  runtime?: GameRuntime;
  io: TableIO;
  send?: GameSend;
  payload?: WireValue;
  body?: SeatAction;
  smartBet?: boolean;
  smartAttemptId?: string;
  incrementalSeatUpdates?: boolean;
  deferReleaseStart?: boolean;
}
export interface GameContext<T extends object = GameTable> extends TableContext<T> {
  session: PlayerSession;
  send: GameSend;
}
export interface SeatAction {
  pos?: number;
  carryIn?: number;
  carryOutAmount?: number;
  changeType?: number;
  isNextStand?: boolean;
  [field: string]: unknown;
}
