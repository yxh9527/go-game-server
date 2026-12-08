export interface DevelopmentRow {
  id: number;
  [field: string]: unknown;
}
export interface DevelopmentMatch extends DevelopmentRow {
  sort_index?: number;
  state?: number;
  blinds_id?: number;
}
export interface DevelopmentTicket extends DevelopmentRow {
  disabled?: boolean;
  remain: number;
}
export interface DevelopmentRate extends DevelopmentRow {
  currency: string;
  rate?: unknown;
  update_time?: unknown;
}
export interface DevelopmentIssuance extends Readonly<Record<string, unknown>> {
  requestId: string;
  id: number;
  userId: number;
  count: number;
}
export interface DevelopmentTicketHold {
  ticket_id: number;
  owner: number;
  is_use: number;
  create_time: number;
}
export interface DevelopmentRoomInput extends Record<string, unknown> {
  game_number?: number;
  game_type: number;
  room_type: number;
  game_room_config_id: number;
  name: string;
  category: "normal" | "hundred" | "slots";
  small_blind?: number;
  big_blind?: number;
  carry_min?: number;
  play_mode?: number;
  room_index?: number;
  room_classification?: number;
  force_show_card?: number;
  straddle?: boolean;
  initial_bet?: number;
  aof_bet?: number;
  sort_index?: number;
  hundred_min_bet?: number;
  hundred_max_bet?: number;
  ante?: number;
  see_card_no?: number;
  tax_type?: number;
  tax_percent?: number;
}
export interface DevelopmentRoom extends DevelopmentRoomInput {
  game_number: number;
  id: number;
  state: number;
  sort_index: number;
  create_time: number;
  update_time: number;
  payload: string;
  room_index: number;
  small_blind: number;
  big_blind: number;
  carry_min: number;
  force_show_card: number;
  play_mode: number;
  hundred_min_bet: number;
  hundred_max_bet: number;
}
export interface DevelopmentRoomPayload {
  roomType: number;
  gameRoomConfigId: number;
  totalPeople: number;
  smallBlind: number;
  bigBlind: number;
  carryMin: number;
  playMode: number;
  roomIndex: number;
  forceShowCard: boolean;
  hundredMinBet: number;
  hundredMaxBet: number;
  key: string;
  straddle?: boolean;
  initialBet?: number;
  roomClassification?: number;
  aofBet?: number;
  maxPeople?: number;
  [field: string]: unknown;
}
