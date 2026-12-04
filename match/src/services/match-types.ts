export type MatchInput = Readonly<Record<string, unknown>>;
export type MatchNumberField =
  | "register_gold"
  | "service_gold"
  | "register_ticket"
  | "init_point"
  | "min_player"
  | "max_player"
  | "delay_register_level"
  | "delay_register_time"
  | "rebuy_time";
export type MatchPreparedTemplate = Record<string, unknown> &
  Record<MatchNumberField, number> & {
    agent_id: number;
    refund_service_fee: 1;
    start_time?: number;
    // The original code defaults these values without validating their shape.
    currency: unknown;
    game_type: unknown;
    room_type: unknown;
    force_show_card: unknown;
    state?: unknown;
    award_json?: unknown;
  };
/** Stored records follow the original data-center contract. Reading a row does
 * not rerun preparation or normalize its historic fields. */
export interface MatchServiceRow extends Record<string, unknown> {
  id: number;
}
export interface MatchTemplateStore {
  listMatches(): Promise<MatchServiceRow[]>;
  getMatch(id: unknown): Promise<MatchServiceRow | null>;
  getAward(id: unknown): Promise<{ detail?: unknown } | null>;
  insertMatch(row: MatchInput): Promise<MatchServiceRow>;
  updateMatch(id: unknown, patch: MatchInput): Promise<MatchServiceRow | null>;
}
export interface MatchTemplateRuntime {
  env?: string;
  hotVersion?: string | number;
  clock?: () => number;
  store: MatchTemplateStore;
  bus: { publish(channel: string, payload: string): Promise<unknown> };
}
