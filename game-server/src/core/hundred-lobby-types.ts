import type { GameKind, RoomConfig, RoomState, PlayerSession } from "../../../shared/types";

export interface HundredLobbyTable {
  roomId: number;
  roomType: number;
  playMode?: number;
  phaseEndsAt?: unknown;
  cfg: RoomConfig;
  baccaratOwnerSettings?: { bg?: unknown; dealer?: unknown };
  baccaratOwner?: { uid?: unknown };
  config?: { ownerDefaults?: { bg?: unknown; dealer?: unknown } };
}
export interface HundredLobbyWheelResult {
  innerValue: number;
  outerValue: number;
}
/** Public wheel snapshots already supply this road projection. */
export interface HundredLobbyWays extends Record<number, unknown> {
  2?: { ways: (number | HundredLobbyWheelResult)[]; [field: string]: unknown };
}
export interface HundredLobbyInfo extends Record<string, unknown> {
  roomId: number;
  roomType: number;
  playMode?: number;
  ways?: HundredLobbyWays | null;
}
export interface HundredLobbyConfig {
  initialWays?(): HundredLobbyWays;
}
export interface HundredLobbyRules {
  defaultOuter?: readonly unknown[];
  defaultInner?: readonly unknown[];
}
/** Concrete game/config pairs stay in their original dispatcher. */
export interface HundredLobbyGame {
  id: string;
  kind: GameKind;
  config: object;
  enterSnapshot?(table: RoomState, session: PlayerSession): unknown;
  rulesForRoom?(row: RoomConfig, config: object): unknown;
}
export type HundredLobbyGameOf = (roomType: number, table?: RoomState) => HundredLobbyGame | null | undefined;
export interface HundredLobbyRuntime {
  configs?: RoomConfig[];
  registry: {
    tables?: Map<string, RoomState>;
    getTable(roomId: number, agentId: number, gameId: string): RoomState | null;
  };
}
export interface HundredLobbySelection {
  gameType?: unknown;
  roomType?: unknown;
}
export interface HundredLobbyCard {
  gameRoomConfigId: number;
  roomType: number;
  roomIndex: number;
  roomId: number;
  gameStatus: number;
  gameStatusStartTime: number;
  gameStatusDuration: number;
  serverNow: number;
  extendInfo: string;
  vipTableData?: { bg: unknown; dealer: unknown; hostUid?: unknown };
}
