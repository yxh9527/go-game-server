import type { SlotsSettings, SlotsTable } from "../../core/slots-types.ts";
export interface ScratchReelProfile {
  readonly rows: number;
  readonly strips: readonly (readonly number[])[];
}
export interface ScratchSettings extends SlotsSettings {
  kind: "slots";
  confRoomType: string;
  gameName: string;
  title: string;
  defaultConfigId: number;
  defaultMaxBet: number;
  maskSize: number;
  reelProfile: ScratchReelProfile;
  denominations: readonly number[];
  winMultipliers: readonly number[];
}
export interface ScratchTable extends SlotsTable {
  config: ScratchSettings;
  agentId?: number;
}
export type ScratchMethod = "state" | "reveal" | "search" | "purchase";
export interface ScratchResponse extends Record<string, unknown> {
  code: number;
}
