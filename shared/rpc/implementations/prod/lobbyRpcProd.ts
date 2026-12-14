import { createDataCenterStore } from "./dataCenterStore";
import type { LobbyRpcService, MatchPublicationRequest, StoreRowInput } from "../../../types";

export class LobbyRpcProd implements LobbyRpcService {
  declare store: ReturnType<typeof createDataCenterStore>;

  constructor() {
    this.store = createDataCenterStore();
  }

  listRooms() {
    return this.store.listRooms();
  }

  listFinanceGames() {
    return this.store.listFinanceGames();
  }

  listMatches() {
    return this.store.listMatches();
  }

  getMatch(id: unknown) {
    return this.store.getMatch(id);
  }
  deleteMatch(id: unknown) {
    return this.store.deleteMatch(id);
  }
  deleteTicket(id: unknown) {
    return this.store.deleteTicket(id);
  }
  issueTickets(request: StoreRowInput) {
    return this.store.issueTickets(request);
  }

  insertMatch(row: StoreRowInput) {
    return this.store.insertMatch(row);
  }

  publishMatches(request: MatchPublicationRequest) {
    return this.store.publishMatches(request);
  }

  updateMatch(id: unknown, patch: StoreRowInput) {
    return this.store.updateMatch(id, patch);
  }

  getAward(id: unknown) {
    return this.store.getAward(id);
  }

  listTickets() {
    return this.store.listTickets();
  }

  insertTicket(row: StoreRowInput) {
    return this.store.insertTicket(row);
  }

  updateTicket(id: unknown, patch: StoreRowInput) {
    return this.store.updateTicket(id, patch);
  }

  listRates() {
    return this.store.listRates();
  }

  upsertRate(row: StoreRowInput) {
    return this.store.upsertRate(row);
  }

  listAwards() {
    return this.store.listAwards();
  }

  insertAward(row: StoreRowInput) {
    return this.store.insertAward(row);
  }

  updateAward(id: unknown, patch: StoreRowInput) {
    return this.store.updateAward(id, patch);
  }

  listBlinds() {
    return this.store.listBlinds();
  }

  insertBlinds(row: StoreRowInput) {
    return this.store.insertBlinds(row);
  }

  updateBlinds(id: unknown, patch: StoreRowInput) {
    return this.store.updateBlinds(id, patch);
  }

  deleteBlinds(id: unknown) {
    return this.store.deleteBlinds(id);
  }

  listMatchPlayers() {
    return this.store.listMatchPlayers();
  }

  listMatchRooms() {
    return this.store.listMatchRooms();
  }

  countUnusedTickets(userId: unknown) {
    return this.store.countUnusedTickets(userId);
  }
}
