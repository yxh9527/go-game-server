import type {
  GameRuntime,
  RoomConfig,
  RoomState,
  PlayerSession,
  ServiceConfig,
  TournamentBlindConfig,
  TournamentClock,
} from "../../../../shared/types";

export interface TournamentGameConfig extends TournamentBlindConfig {
  initPoint: number;
  distributed?: boolean;
  forceShowCard?: unknown;
  rebuyLimit?: number;
  lateLevel?: unknown;
  lateSeconds?: unknown;
}
export interface TournamentGamePlayer {
  uid: number;
  point: number;
  name?: unknown;
  icon?: unknown;
}
export interface TournamentGameMember extends TournamentGamePlayer {
  pos: number;
  state?: number;
  bot?: boolean;
  lastOperation?: number;
  totalBet?: number;
  streetBet?: number;
  dealer?: boolean;
  clubId?: number;
  openingPoint?: number;
  hole?: number[];
  folded?: boolean;
  allIn?: boolean;
}
export interface TournamentAward extends Record<string, unknown> {
  uid: number;
  rank: number;
  award: number;
  ticketNum: number;
}
export interface TournamentGameTable {
  roomId: number;
  roomType: number;
  gameId: string;
  agentId?: number;
  cfg: RoomConfig;
  config: TournamentGame["config"];
  members: TournamentGameMember[];
  observers: unknown[];
  phase: string;
  startAt: number;
  hand: object | null;
  standby?: boolean;
  history?: unknown[];
  retired?: boolean;
  fairCodes?: Map<unknown, unknown>;
  playerPanelHands?: Map<unknown, unknown>;
  playerPanelBots?: Map<unknown, unknown>;
  roomFeatures?: { players?: Map<unknown, unknown> };
  mtt: {
    id: number;
    index: number;
    level: number;
    config: TournamentGameConfig;
    clock: TournamentClock;
    paused: boolean;
    closed?: boolean;
    finished?: boolean;
    fault?: unknown;
    reentries?: Map<number, number>;
    finalResults?: Map<number, object>;
  };
}
export interface TournamentGameMatch {
  id: number;
  agentId: number;
  release: TournamentGameRelease;
  config: TournamentGameConfig;
  roster: number[];
  tables: TournamentGameTable[];
  revision: number;
  clock: TournamentClock;
  reentries: Map<number, number>;
  pauseVersion?: number;
  finished?: boolean;
  invalidated?: boolean;
  waitingForReentry?: boolean;
  controlVersion?: number;
  prepared?: { digest: string; release: TournamentGameRelease };
  committedDigest?: string;
  releasedRevision?: number;
  initialReleased?: boolean;
  retiredTables?: TournamentGameTable[];
  moves?: { table: TournamentGameTable; uid: number; roomId: number }[];
  finalResults?: Map<number, object>;
  awardsAcknowledged?: boolean;
  awardsDigest?: string;
  cleanupAt?: number;
}
export interface TournamentGamePlacement {
  room_id: number;
  room_index: number;
  gameServerId: string;
  players: TournamentGamePlayer[];
}
export interface TournamentGameCheckpoint {
  version: number;
  gameRelease?: string;
  digest: string;
  roster: number[];
  tables: TournamentGamePlacement[];
  reentries?: Record<string, number>;
  finished?: boolean;
  waitingForReentry?: boolean;
}
export interface TournamentGameAdmission extends TournamentGamePlayer {
  key?: unknown;
  reentry?: unknown;
  reentryNumber?: number;
}
/** Action-specific property view of signed input. Original guards still validate each operation. */
export interface TournamentGamePayload extends Record<string, unknown> {
  agentId: number;
  matchId: number;
  action: string;
  gameRelease?: string;
  config: TournamentGameConfig;
  players: TournamentGamePlayer[];
  roster: number[];
  tables: TournamentGamePlacement[];
  revision?: unknown;
  admissions?: TournamentGameAdmission[];
  checkpoint: TournamentGameCheckpoint;
  controlVersion?: number;
  clock?: TournamentClock;
  pauseVersion?: number;
  paused?: unknown;
  results?: TournamentAward[];
}
export interface TournamentGameState {
  matches: Map<string, TournamentGameMatch>;
  nextRoomId: number;
  tombstones?: Map<string, { expiresAt: number }>;
  processId?: string;
}
export interface TournamentGameSession {
  userId: number;
  agentId?: number;
  roomId?: number;
  gameId?: string;
  inRoom?: boolean;
  ws?: unknown;
  leaveTask?: unknown;
  roomLeave?: { table?: TournamentGameTable };
}
export interface TournamentGameIO {
  broadcast(messageId: number, payload?: unknown): void;
  send(socket: unknown, messageId: number, payload?: unknown): void;
  sendUser(userId: number, messageId: number, payload?: unknown): void;
  forEachPlayer(visit: (session: TournamentGameSession) => void): void;
}
export type TournamentGameIoOf = (table: TournamentGameTable) => TournamentGameIO;
export interface TournamentGame {
  kind: "normal";
  id: string;
  config: { maxPeople: number };
  createTable(roomId: number, roomType: number, cfg: RoomConfig): RoomState;
  queueStart(table: RoomState): unknown;
  watch(table: RoomState, session: PlayerSession): unknown;
  roomInfo(table: RoomState): unknown;
}
export interface TournamentGameRelease {
  readonly id: string;
  readonly game: TournamentGame;
}
export interface TournamentGameRuntime {
  env?: string;
  clock?: () => number;
  gameServerDraining?: unknown;
  tournamentRooms?: TournamentGameState;
  config?: ServiceConfig & { tournament_cleanup_delay_ms?: unknown };
  registry: {
    tables: Map<unknown, { roomId?: number }>;
    sessions: Map<unknown, TournamentGameSession>;
    getTable(roomId: number, agentId?: number, gameId?: string): TournamentGameTable | null;
    setTable(
      roomId: number,
      table: TournamentGameTable,
      agentId?: number,
      gameId?: string,
    ): unknown;
    removeTable(roomId: number, agentId?: number, gameId?: string): unknown;
  };
  rpc?: {
    lobby?: { getMatch(id: number): Promise<{ agent_id?: unknown; state?: unknown } | null> };
  };
}
export interface TournamentGameSocket {
  readyState: number;
  send(data: string): unknown;
}
export interface TournamentDevSecret {
  devControlSecret: string;
}
export type TournamentDevIoOf = (table: { roomId?: number; agentId?: number; gameId?: string }) => {
  send(socket: unknown, messageId: number, balance: number): unknown;
};
export interface TournamentDevPayment {
  createDevTournamentWallet(
    runtime: GameRuntime,
    ioOf: TournamentDevIoOf,
  ): (body: unknown) => Promise<unknown>;
}
export interface TournamentGameError {
  status?: unknown;
  message?: string;
  reason?: unknown;
}
