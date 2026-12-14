import { getGogameStorageClient } from "../../utils/gogameStorageGrpc";
import type {
  DataCenterStoreResults,
  StoreOperation,
  StoreRowInput,
  MatchPublicationRequest,
  DataCenterStore,
  DataCenterStoreClient,
  StorageMatchWork,
} from "../../../types";

export function createDataCenterStore(
  getClient: () => Promise<DataCenterStoreClient> = getGogameStorageClient,
): DataCenterStore {
  const call = async <K extends StoreOperation>(operation: K, payload: unknown = {}) =>
    (await getClient()).call<DataCenterStoreResults[K]>(operation, payload);
  const store = {} as Record<keyof DataCenterStore, unknown>;
  for (const operation of [
    "listRooms",
    "listFinanceGames",
    "listMatches",
    "listTickets",
    "listRates",
    "listAwards",
    "listBlinds",
    "listMatchPlayers",
    "listMatchRooms",
    "listSchedules",
  ] as const) {
    store[operation] = () => call(operation);
  }
  for (const operation of ["getMatch", "getAward"] as const)
    store[operation] = (id: unknown) => call(operation, { id: Number(id) });
  store.deleteBlinds = (id: unknown) => call("deleteBlinds", { id: Number(id) });
  store.deleteMatch = (id: unknown) => call("deleteMatch", { id: Number(id) });
  store.readMatch = (id: unknown) => call("readMatch", { id: Number(id) });
  store.deleteTicket = (id: unknown) => call("deleteTicket", { id: Number(id) });
  store.issueTickets = (request: StoreRowInput) => call("issueTickets", request);
  store.publishMatches = (request: MatchPublicationRequest) => call("publishMatches", request);
  for (const operation of [
    "insertMatch",
    "insertTicket",
    "upsertRate",
    "insertAward",
    "insertBlinds",
  ] as const)
    store[operation] = (row: StoreRowInput) => call(operation, { row });
  for (const operation of ["updateMatch", "updateTicket", "updateAward", "updateBlinds"] as const)
    store[operation] = (id: unknown, patch: StoreRowInput) =>
      call(operation, { id: Number(id), patch });
  store.countUnusedTickets = (userId: unknown) =>
    call("countUnusedTickets", { userId: Number(userId) });
  store.saveSchedule = (id: unknown, row: StoreRowInput) =>
    call("saveSchedule", { id: Number(id) || 0, row });
  store.ensureOccurrence = (schedule: StoreRowInput, slot: StoreRowInput, row: StoreRowInput) =>
    call("ensureOccurrence", { schedule, slot, row });
  store.withMatch = async <T>(id: unknown, work: StorageMatchWork<T>) =>
    (await getClient()).withMatch(Number(id), work);
  return store as DataCenterStore;
}
