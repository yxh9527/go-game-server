import { seedAwards, seedBlinds, seedMatches, seedRates, seedRooms, seedTickets } from "./seed";
import type { WireObject } from "../../shared/wire-value";
import type { StoreRowInput } from "../../shared/types";
import type {
  DevelopmentRoom,
  DevelopmentRow,
  DevelopmentMatch,
  DevelopmentTicket,
  DevelopmentRate,
  DevelopmentIssuance,
  DevelopmentTicketHold,
} from "./store-types";

function clone<T extends object>(row: T): T & WireObject {
  return JSON.parse(JSON.stringify(row)) as T & WireObject;
}

function nextId(map: ReadonlyMap<unknown, unknown>) {
  let max = 0;
  for (const id of map.keys()) {
    if (Number(id) > max) {
      max = Number(id);
    }
  }
  return max + 1;
}

export function createMemoryStore() {
  const rooms = new Map<number, DevelopmentRoom>(seedRooms().map((row) => [row.id, row]));
  const matches = new Map<number, DevelopmentMatch>(seedMatches().map((row) => [row.id, row]));
  const tickets = new Map<number, DevelopmentTicket>(seedTickets().map((row) => [row.id, row]));
  const rates = new Map<string, DevelopmentRate>(seedRates().map((row) => [row.currency, row]));
  const awards = new Map<number, DevelopmentRow>(seedAwards().map((row) => [row.id, row]));
  const blinds = new Map<number, DevelopmentRow>(seedBlinds().map((row) => [row.id, row]));
  const matchPlayers: DevelopmentRow[] = [];
  const matchRooms: DevelopmentRow[] = [];
  const issuedTickets = new Map<string, DevelopmentIssuance>();
  const operatorTicketHolds = new Map<string, DevelopmentTicketHold>();
  const matchPublications = new Map<string, { hash: string; ids: number[] }>();

  return {
    async publishMatches(request: {
      requestId: string;
      configHash: string;
      agents: number[];
      row: StoreRowInput;
    }) {
      const previous = matchPublications.get(request.requestId);
      if (previous) {
        if (previous.hash !== request.configHash)
          throw Object.assign(new Error("发布配置已改变"), { status: 409 });
        return previous.ids.map((id) => clone(matches.get(id)!));
      }
      if (!request.agents.length) throw Object.assign(new Error("暂无代理"), { status: 409 });
      const ids: number[] = [];
      for (const agent_id of request.agents) {
        const id = nextId(matches);
        matches.set(id, { ...request.row, agent_id, id } as DevelopmentMatch);
        ids.push(id);
      }
      matchPublications.set(request.requestId, { hash: request.configHash, ids });
      return ids.map((id) => clone(matches.get(id)!));
    },
    async listRooms() {
      return [...rooms.values()].filter((row) => Number(row.state) === 1).map(clone);
    },
    async listMatches() {
      return [...matches.values()]
        .sort((a, b) => a.sort_index! - b.sort_index! || b.id - a.id)
        .map(clone);
    },
    async getMatch(id: unknown) {
      const row = matches.get(Number(id));
      return row ? clone(row) : null;
    },
    async deleteMatch(id: unknown) {
      const old = matches.get(Number(id));
      if (!old) return null;
      if (Number(old.state) !== 0)
        throw Object.assign(new Error("only draft matches can be deleted"), { status: 409 });
      matches.delete(Number(id));
      return clone(old);
    },
    async insertMatch(rawRow: StoreRowInput) {
      const row = rawRow as Partial<DevelopmentMatch>;
      const id = row.id || nextId(matches);
      const saved = { ...row, id };
      matches.set(id, saved);
      return clone(saved);
    },
    async updateMatch(id: unknown, patch: StoreRowInput) {
      const old = matches.get(Number(id));
      if (!old) {
        return null;
      }
      const saved = { ...old, ...patch, id: Number(id) };
      matches.set(Number(id), saved);
      return clone(saved);
    },
    async getAward(id: unknown) {
      const row = awards.get(Number(id));
      return row ? clone(row) : null;
    },
    async listTickets() {
      return [...tickets.values()].sort((a, b) => a.id - b.id).map(clone);
    },
    async deleteTicket(id: unknown) {
      const old = tickets.get(Number(id));
      if (!old) throw Object.assign(new Error("ticket not found"), { status: 404 });
      old.disabled = true;
      return clone(old);
    },
    async issueTickets(rawRequest: StoreRowInput) {
      const request = rawRequest as DevelopmentIssuance;
      const old = issuedTickets.get(request.requestId);
      if (old) {
        if (JSON.stringify(old) !== JSON.stringify(request))
          throw Object.assign(new Error("issuance request conflict"), { status: 409 });
        return { requestId: request.requestId, issued: request.count, replayed: true };
      }
      const ticket = tickets.get(request.id);
      if (!ticket || ticket.disabled || ticket.remain < request.count)
        throw Object.assign(new Error("门票未开放或库存不足"), { status: 409 });
      ticket.remain -= request.count;
      for (let ordinal = 1; ordinal <= request.count; ordinal++)
        operatorTicketHolds.set(request.requestId + ":" + ordinal, {
          ticket_id: request.id,
          owner: request.userId,
          is_use: 0,
          create_time: Math.floor(Date.now() / 1000),
        });
      issuedTickets.set(request.requestId, clone(request));
      return { requestId: request.requestId, issued: request.count, replayed: false };
    },
    async insertTicket(rawRow: StoreRowInput) {
      const row = rawRow as Pick<DevelopmentTicket, "remain"> & StoreRowInput;
      const id = nextId(tickets);
      const saved = { ...row, id };
      tickets.set(id, saved);
      return clone(saved);
    },
    async updateTicket(id: unknown, patch: StoreRowInput) {
      const old = tickets.get(Number(id));
      if (!old) {
        return null;
      }
      const saved = { ...old, ...patch, id: Number(id) };
      tickets.set(Number(id), saved);
      return clone(saved);
    },
    async listRates() {
      return [...rates.values()].sort((a, b) => a.id - b.id).map(clone);
    },
    async upsertRate(rawRow: StoreRowInput) {
      const row = rawRow as Pick<DevelopmentRate, "currency" | "rate" | "update_time"> &
        StoreRowInput;
      const exist = rates.get(row.currency);
      if (!exist) {
        let max = 0;
        for (const item of rates.values()) {
          if (item.id > max) {
            max = item.id;
          }
        }
        const saved = { ...row, id: max + 1 };
        rates.set(row.currency, saved);
        return clone(saved);
      }
      const saved = { ...exist, rate: row.rate, update_time: row.update_time };
      rates.set(row.currency, saved);
      return clone(saved);
    },
    async listAwards() {
      return [...awards.values()].sort((a, b) => a.id - b.id).map(clone);
    },
    async insertAward(row: StoreRowInput) {
      const id = nextId(awards);
      const saved = { ...row, id };
      awards.set(id, saved);
      return clone(saved);
    },
    async updateAward(id: unknown, patch: StoreRowInput) {
      const old = awards.get(Number(id));
      if (!old) {
        return null;
      }
      const saved = { ...old, ...patch, id: Number(id) };
      awards.set(Number(id), saved);
      return clone(saved);
    },
    async listBlinds() {
      return [...blinds.values()].sort((a, b) => a.id - b.id).map(clone);
    },
    async insertBlinds(row: StoreRowInput) {
      const id = nextId(blinds);
      const saved = { ...row, id };
      blinds.set(id, saved);
      return clone(saved);
    },
    async updateBlinds(id: unknown, patch: StoreRowInput) {
      const old = blinds.get(Number(id));
      if (!old) {
        return null;
      }
      const saved = { ...old, ...patch, id: Number(id) };
      blinds.set(Number(id), saved);
      return clone(saved);
    },
    async listMatchPlayers() {
      return matchPlayers.map(clone);
    },
    async deleteBlinds(id: unknown) {
      if ([...matches.values()].some((row) => Number(row.blinds_id) === Number(id)))
        throw Object.assign(new Error("blinds in use"), { status: 409 });
      const old = blinds.get(Number(id));
      if (!old) return null;
      blinds.delete(Number(id));
      return clone(old);
    },
    async listMatchRooms() {
      return matchRooms.map(clone);
    },
    async countUnusedTickets(userId: unknown) {
      return [...operatorTicketHolds.values()].filter(
        (h) => h.owner === Number(userId) && h.is_use === 0,
      ).length;
    },
  };
}
