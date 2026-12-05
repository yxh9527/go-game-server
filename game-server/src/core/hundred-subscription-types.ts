import type {
  GameKind,
  GameRuntime,
  GameTable,
  RoomConfig,
  RoomState,
  PlayerSession,
} from "../../../shared/types";
import type { GameContext } from "./game-types";
export interface HundredSubscriptionEntry {
  gameId: string;
  roomId: number;
  contexts: Set<number>;
  lastContext?: number;
}
export interface HundredSubscriptionSession {
  userId?: number;
  agentId?: number;
  hundredInRoom?: boolean;
  hundredGameId?: string;
  hundredRoomId?: number;
  hundredRoomIds?: Set<number>;
  hundredSubscriptions?: Map<number, HundredSubscriptionEntry>;
}
export interface HundredSubscriptionTable extends Pick<
  GameTable,
  "roomId" | "roomType" | "gameId" | "kind"
> {
  agentId?: number;
  people?: number;
  visitors?: Set<number>;
  playMode?: number;
  roomIndex?: number;
  cfg?: RoomConfig;
}
export interface HundredConfiguredGame {
  id: string;
  kind: GameKind;
  roomTypes: readonly number[];
  createTable(roomId: number, roomType: number, row: RoomConfig): RoomState;
}
export interface HundredSubscriptionGame extends HundredConfiguredGame {
  multiRoomSnapshot?: unknown;
  enter(table: RoomState, session: PlayerSession): unknown;
  onLeave(ctx: {
    runtime: GameRuntime;
    table: RoomState;
    session: PlayerSession;
    io: GameContext["io"];
  }): unknown;
}
export interface HundredSubscriptionRuntime {
  configs?: RoomConfig[];
  registry: {
    tables: ReadonlyMap<string, HundredSubscriptionTable>;
    getTable(
      roomId: number | undefined,
      agentId?: number,
      gameId?: string,
    ): HundredSubscriptionTable | null;
    listAgentGameRooms(agentId: number | undefined, gameId: string): HundredSubscriptionTable[];
    setTable(
      roomId: number,
      table: HundredSubscriptionTable,
      agentId?: number,
      gameId?: string,
    ): unknown;
  };
}
export interface HundredRoomRequest {
  roomType?: unknown;
  roomIds?: unknown;
}
export interface HundredSubscriptionRequest extends HundredRoomRequest {
  customData?: unknown;
  mulRoomTypeList?: HundredRoomRequest[];
}
export type HundredSubscriptionGameLookup = (
  roomType: number,
  table?: object,
) => HundredSubscriptionGame | null | undefined;
export type HundredSubscriptionIO = (table: RoomState) => GameContext["io"];
export type HundredConfigCheck = (row: RoomConfig) => unknown;
