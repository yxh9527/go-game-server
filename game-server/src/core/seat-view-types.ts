/** Views of the existing room/session owner; interpreting these does not copy state. */
export interface SeatViewMember {
  uid?: number;
  pos: number;
  point: number;
  pendingDeparture?: unknown;
  carryDeadline?: unknown;
  casinoWalletSession?: unknown;
}

export interface SeatViewTable {
  kind?: string;
  gameId: string;
  playMode?: number;
  agentId?: number;
  roomId?: number;
  roomRules?: { maxPeople?: number };
  config?: { maxPeople?: number };
  members: SeatViewMember[];
  hand?: { players?: { uid?: number }[]; participants?: { uid?: number }[] } | null;
}

export interface SeatViewSession {
  userId?: number;
  wallet?: number;
  seatView?: { key: string; offset: number };
}

/** Untyped wire fields stay unknown. Only position fields are interpreted here. */
export interface SeatViewRow extends Record<string, unknown> {
  pos?: unknown;
  displaySeat?: unknown;
  bankerPos?: unknown;
  point?: unknown;
  memberList?: unknown;
  memberDeskInfos?: unknown;
}
