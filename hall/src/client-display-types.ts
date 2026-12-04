import type { TournamentClock } from "../../shared/tournament-blinds-types.ts";
import type { HallMatchPlayerRow, HallMatchTableRow, HallMetadataRow } from "./store-types.ts";

/** Configuration list elements retain original wire values until the existing conversions. */
export interface HallDisplayPrizeItem extends Record<string, unknown> {
  kind?: unknown;
  currency?: unknown;
  amount?: unknown;
}
export interface HallDisplayPrize extends Record<string, unknown> {
  rank?: unknown;
  items?: HallDisplayPrizeItem[] | null;
}
export interface HallDisplayBlind extends Record<string, unknown> {
  min?: unknown;
  max?: unknown;
  interval?: unknown;
}
/** Published tournament clocks supply these fields; this view adds no JSON validation. */
export interface HallDisplayClock extends TournamentClock {
  index?: unknown;
}
export interface HallMatchDisplayOptions {
  player?: HallMatchPlayerRow | null;
  players?: HallMatchPlayerRow[] | null;
  tables?: HallMatchTableRow[] | null;
  award?: HallMetadataRow | null;
  blinds?: HallMetadataRow | null;
  publicGameServer?: unknown;
  gameServer?: unknown;
}
export interface HallRoomDisplayRow extends Record<string, unknown> {
  payload?: unknown;
  room_type?: unknown;
  game_room_config_id?: unknown;
  play_mode?: unknown;
  room_index?: unknown;
  small_blind?: unknown;
  big_blind?: unknown;
  carry_min?: unknown;
  force_show_card?: unknown;
}
export interface HallClientRoom extends Record<string, unknown> {
  roomType: number;
  gameRoomConfigId: number;
  playMode: number;
  roomIndex: number;
  smallBlind: number;
  bigBlind: number;
  carryMin: number;
  forceShowCard: unknown;
  totalPeople: number;
  serverNow: number;
}
