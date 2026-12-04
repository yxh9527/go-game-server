import type { RoomConfig } from "../../shared/types.ts";

/** Original RPC/PubSub row values. Cache keys are converted, row fields are not. */
export interface HallMatchRow extends Record<string, unknown> {
  id?: unknown;
  state?: unknown;
  championship_name?: unknown;
}
export interface HallMatchPlayerRow extends Record<string, unknown> {
  match_id?: unknown;
  player_id?: unknown;
}
export interface HallMatchTableRow extends Record<string, unknown> {
  match_id?: unknown;
  room_id?: unknown;
}
export interface HallMetadataRow extends Record<string, unknown> {
  id?: unknown;
  deleted?: unknown;
}
export interface HallMetadataRows {
  awards?: Iterable<HallMetadataRow> | null;
  blinds?: Iterable<HallMetadataRow> | null;
}
export interface HallMetadataDelta {
  kind?: unknown;
  row?: HallMetadataRow | null;
}
export interface HallCacheEnvelope {
  event?: unknown;
  data?: unknown;
}
export interface HallMatchDelta extends HallMatchRow, HallMatchPlayerRow {
  match?: HallMatchRow | null;
  sequence?: unknown;
  players?: Iterable<HallMatchPlayerRow> | null;
  tables?: HallMatchTableRow[] | null;
}
export interface HallMetadataAccess {
  replaceMetadata(rows: HallMetadataRows): void;
  getAward(id: unknown): HallMetadataRow | undefined;
  getBlinds(id: unknown): HallMetadataRow | undefined;
}
export interface HallMetadataState {
  awards: Map<number, HallMetadataRow>;
  blinds: Map<number, HallMetadataRow>;
  apply?: ((raw: unknown) => unknown) | undefined;
}
export interface HallMetadataInput extends Partial<HallMetadataAccess> {
  applyEnvelope?(raw: unknown): unknown;
}
export interface HallMetadataTarget extends HallMetadataInput {
  [key: symbol]: HallMetadataState | undefined;
}
export interface HallMatchStoreCore {
  supportsTournamentSnapshots: boolean;
  replaceMatches(rows: Iterable<HallMatchRow> | null | undefined): void;
  replacePlayers(rows: Iterable<HallMatchPlayerRow> | null | undefined): void;
  replaceTables(rows: Iterable<HallMatchTableRow> | null | undefined): void;
  upsertMatch(row: HallMatchRow | null | undefined): void;
  getMatch(id: unknown): HallMatchRow | null;
  listMatches(): HallMatchRow[];
  getPlayer(matchId: unknown, playerId: unknown): HallMatchPlayerRow | null;
  getPlayers(matchId: unknown): HallMatchPlayerRow[];
  getTables(matchId: unknown): HallMatchTableRow[];
  applyEnvelope(raw: unknown): void;
}
export type HallMatchStore = HallMatchStoreCore & HallMetadataAccess;
export interface HallRoomStore {
  replace(rows: RoomConfig[] | null | undefined): void;
  list(): RoomConfig[];
}
