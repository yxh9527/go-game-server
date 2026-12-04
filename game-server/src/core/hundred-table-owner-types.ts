import type { RoomState, GameDefinition } from "../../../shared/types.ts";
import type { WalletSession } from "../wallet/types.ts";
import type { GameSend } from "./game-types.ts";
import type { HundredBet } from "./hundred-types.ts";

export interface TableOwnerSettings {
  betTime: number;
  peekTime: number;
  dealer: number;
  bg: number;
}
export interface TableOwnerConfig extends Record<string, unknown> {
  ownerDefaults?: Partial<TableOwnerSettings>;
  ownerOnlyBet?: boolean;
  ownerCanFlyWithBets?: boolean;
  ownerShuffleAfterHands?: number;
  ownerAppearanceCooldownSeconds?: number;
  ownerAppearance?: { dealerRanges?: readonly (readonly number[])[]; bgRange?: readonly number[] };
}
export interface TableOwner {
  uid: number;
  name: unknown;
  appearanceAt: number;
  claimedAt: number;
  releasePending: boolean;
}
export interface TableOwnerState {
  baccaratOwner?: TableOwner | null;
  baccaratOwnerSettings?: TableOwnerSettings;
  baccaratOwnerPending?: Partial<TableOwnerSettings>;
  baccaratOwnerPeekFinished?: string;
}
export interface TableOwnerTable extends TableOwnerState {
  roomId: number;
  state: number;
  inning: number;
  playMode?: number;
  phaseEndsAt?: number;
  hundredPhaseIndex?: number;
  cfg?: { play_mode?: number; vip_min_balance?: unknown };
  config?: TableOwnerConfig & Pick<GameDefinition, "id" | "kind" | "roomTypes">;
  playerBets: Map<number, HundredBet[]>;
  lastResult?: { settled?: boolean } | null;
  shoeHands?: number;
  shuffleRequested?: boolean;
  baccaratFlying?: boolean;
}
export interface TableOwnerIO {
  broadcast: GameSend;
}
export interface TableOwnerHost {
  table: RoomState;
  io: TableOwnerIO;
}
export interface TableOwnerPlayerHost extends TableOwnerHost {
  session: WalletSession;
  send: GameSend;
}
export type TableOwnerContext = Omit<TableOwnerPlayerHost, "table"> & { table: TableOwnerTable };
export type TableOwnerTableContext = Omit<TableOwnerHost, "table"> & { table: TableOwnerTable };
export interface TableOwnerRequest {
  backgroundEnter?: unknown;
  vipTableMode?: unknown;
  roomId?: unknown;
  betTime?: unknown;
  peekTime?: unknown;
  newShoe?: unknown;
  dealer?: unknown;
  bg?: unknown;
}
