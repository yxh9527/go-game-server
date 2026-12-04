/** Original configuration and selector values, before the existing conversions. */
export interface HallSelectionRow extends Record<string, unknown> {
  game_type?: unknown;
  room_type?: unknown;
  game_room_config_id?: unknown;
  room_index?: unknown;
  play_mode?: unknown;
  state?: unknown;
  sort_index?: unknown;
  force_show_card?: unknown;
  small_blind?: unknown;
  big_blind?: unknown;
  carry_min?: unknown;
  payload?: unknown;
  shield?: unknown;
  ante?: unknown;
  room_classification?: unknown;
  see_card_no?: unknown;
}
export interface HallRoomSelectors extends Record<string, unknown> {
  gameType?: unknown;
  subGameType?: unknown;
  roomType?: unknown;
  playMode?: unknown;
  forceShowCard?: unknown;
  gameRoomConfigId?: unknown;
  roomIndex?: unknown;
  smallBlind?: unknown;
  bigBlind?: unknown;
  ante?: unknown;
  carryMin?: unknown;
  seeCardNo?: unknown;
  roomClassification?: unknown;
  key?: unknown;
}
export interface HallSelectionPayload extends Record<string, unknown> {
  seeCardNo?: unknown;
  qznn?: { seeCardNo?: unknown } | null;
  maxPeople?: unknown;
}
export interface HallEntryConfig {
  game_server?: string;
  hundred_server?: string;
  game_shield?: unknown;
}
export interface HallEnterRoomPayload extends Record<string, unknown> {
  roomId: number;
  roomType: number;
  playMode: number;
  roomIndex: number;
  smallBlind: number;
  bigBlind: number;
  carryMin: number;
  forceShowCard: boolean;
  gameRoomConfigId: number;
  key: string;
  domain: string;
  shield: unknown;
  hundredDomain: string;
  ante?: number;
  initialBet?: number;
  roomClassification?: number;
  seeCardNo?: number;
  criticalFlag?: boolean;
  criticalAnte?: number;
  criticalInterval?: string;
  straddle?: boolean;
  aofBet?: number;
  openHundredGame?: boolean;
}
