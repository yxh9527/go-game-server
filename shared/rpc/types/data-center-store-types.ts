import type { RoomConfig } from "../../types.ts";
import type { WireObject } from "../../wire-value.ts";
import type { FinanceGameRoute } from "../game-routes.ts";
import type {
  StorageTransport,
  StorageMatchDocument,
  StorageMatchWork,
} from "./storage-transport-types.ts";

/** These are existing data-center result contracts, not JSON validators.
 * Configuration metadata retains its original wire values until interpreted. */
export interface DataCenterStoreResults {
  listRooms: RoomConfig[];
  listFinanceGames: FinanceGameRoute[];
  listMatches: WireObject[];
  listTickets: WireObject[];
  listRates: WireObject[];
  listAwards: WireObject[];
  listBlinds: WireObject[];
  listMatchPlayers: WireObject[];
  listMatchRooms: WireObject[];
  listSchedules: WireObject[];
  getMatch: WireObject | null;
  getAward: WireObject | null;
  deleteBlinds: unknown;
  deleteMatch: WireObject | null;
  deleteTicket: unknown;
  readMatch: StorageMatchDocument | null;
  issueTickets: unknown;
  insertMatch: WireObject;
  insertTicket: WireObject;
  upsertRate: WireObject;
  insertAward: WireObject;
  insertBlinds: WireObject;
  updateMatch: WireObject | null;
  updateTicket: WireObject | null;
  updateAward: WireObject | null;
  updateBlinds: WireObject | null;
  countUnusedTickets: number;
  saveSchedule: WireObject;
  ensureOccurrence: WireObject | null;
}
export type StoreOperation = keyof DataCenterStoreResults;
export type StoreListOperation =
  | "listRooms"
  | "listFinanceGames"
  | "listMatches"
  | "listTickets"
  | "listRates"
  | "listAwards"
  | "listBlinds"
  | "listMatchPlayers"
  | "listMatchRooms"
  | "listSchedules";
export type StoreGetOperation =
  | "getMatch"
  | "getAward"
  | "deleteBlinds"
  | "deleteMatch"
  | "readMatch"
  | "deleteTicket"
  | "countUnusedTickets";
export type StoreInsertOperation =
  "insertMatch" | "insertTicket" | "upsertRate" | "insertAward" | "insertBlinds";
export type StoreUpdateOperation = "updateMatch" | "updateTicket" | "updateAward" | "updateBlinds";
export type StoreRowInput = Readonly<Record<string, unknown>>;
export type DataCenterStore = {
  [K in StoreListOperation]: () => Promise<DataCenterStoreResults[K]>;
} & { [K in StoreGetOperation]: (id: unknown) => Promise<DataCenterStoreResults[K]> } & {
  [K in StoreInsertOperation]: (row: StoreRowInput) => Promise<DataCenterStoreResults[K]>;
} & {
  [K in StoreUpdateOperation]: (
    id: unknown,
    patch: StoreRowInput,
  ) => Promise<DataCenterStoreResults[K]>;
} & {
  issueTickets(request: StoreRowInput): Promise<DataCenterStoreResults["issueTickets"]>;
  saveSchedule(id: unknown, row: StoreRowInput): Promise<DataCenterStoreResults["saveSchedule"]>;
  ensureOccurrence(
    schedule: StoreRowInput,
    slot: StoreRowInput,
    row: StoreRowInput,
  ): Promise<DataCenterStoreResults["ensureOccurrence"]>;
  withMatch<T>(id: unknown, work: StorageMatchWork<T>): Promise<T | null>;
};
export type DataCenterStoreClient = Pick<StorageTransport, "call" | "withMatch">;
