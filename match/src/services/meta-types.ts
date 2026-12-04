export type MatchMetaInput = Readonly<Record<string, unknown>>;
export interface MatchMetaRow extends Record<string, unknown> {
  id: number;
}
export interface MatchTicketFields {
  name: string;
  price: number;
  currency: unknown;
  match_id: number;
  num: number;
  remain: number;
}
export interface MatchTicketIssue extends Record<string, unknown> {
  id: unknown;
  userId: number;
  count: number;
  agentId: number;
  requestId: string;
}
/** Existing storage response contracts; the service does not validate all
 * returned fields or reinterpret arbitrary issuance receipts. */
export interface MatchMetaStore {
  listTickets(): Promise<MatchMetaRow[]>;
  insertTicket(row: MatchMetaInput): Promise<MatchMetaRow>;
  updateTicket(id: unknown, row: MatchMetaInput): Promise<MatchMetaRow | null>;
  deleteTicket(id: unknown): Promise<unknown>;
  issueTickets(request: MatchTicketIssue): Promise<unknown>;
  listRates(): Promise<MatchMetaRow[]>;
  upsertRate(row: MatchMetaInput): Promise<MatchMetaRow>;
  listAwards(): Promise<MatchMetaRow[]>;
  getAward(id: unknown): Promise<MatchMetaRow | null>;
  insertAward(row: MatchMetaInput): Promise<MatchMetaRow>;
  updateAward(id: unknown, row: MatchMetaInput): Promise<MatchMetaRow | null>;
  listBlinds(): Promise<MatchMetaRow[]>;
  insertBlinds(row: MatchMetaInput): Promise<MatchMetaRow>;
  updateBlinds(id: unknown, row: MatchMetaInput): Promise<MatchMetaRow | null>;
  deleteBlinds(id: unknown): Promise<MatchMetaRow | null>;
  listMatches(): Promise<MatchMetaRow[]>;
}
export interface MatchMetaRuntime {
  env?: string;
  hotVersion?: string | number;
  store: MatchMetaStore;
  bus?: { publish(channel: string, message: string): Promise<unknown> };
  rpc?: { gateway?: { getLoginData(userId: number): Promise<{ agentId?: unknown } | null> } };
  tournamentMemory?: { schedules?: ReadonlyMap<unknown, { payload?: unknown }> };
}
