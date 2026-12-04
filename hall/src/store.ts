import type { RoomConfig } from "../../shared/types";
import type {
  HallMatchRow,
  HallMatchPlayerRow,
  HallMatchTableRow,
  HallMetadataRow,
  HallMetadataDelta,
  HallCacheEnvelope,
  HallMatchDelta,
  HallMatchStore,
  HallRoomStore,
} from "./store-types";
export function createMatchStore(): HallMatchStore {
  const matches = new Map<number, HallMatchRow>();
  const players = new Map<string, HallMatchPlayerRow>();
  const tables = new Map<number, HallMatchTableRow[]>();
  const sequences = new Map<number, number>();
  const awards = new Map<number, HallMetadataRow>();
  const blinds = new Map<number, HallMetadataRow>();

  function playerKey(matchId: unknown, playerId: unknown): string {
    return `${matchId}:${playerId}`;
  }

  function upsertMatch(row: HallMatchRow | null | undefined) {
    if (row?.id != null) matches.set(Number(row.id), row);
  }

  return {
    replaceMetadata({ awards: nextAwards, blinds: nextBlinds }) {
      if (nextAwards) {
        awards.clear();
        for (const row of nextAwards) awards.set(Number(row.id), row);
      }
      if (nextBlinds) {
        blinds.clear();
        for (const row of nextBlinds) blinds.set(Number(row.id), row);
      }
    },
    getAward(id) {
      return awards.get(Number(id));
    },
    getBlinds(id) {
      return blinds.get(Number(id));
    },
    replaceMatches(rows) {
      matches.clear();
      for (const row of rows || []) {
        matches.set(Number(row.id), row);
      }
    },
    replacePlayers(rows) {
      players.clear();
      for (const row of rows || []) {
        players.set(playerKey(row.match_id, row.player_id), row);
      }
    },
    replaceTables(rows) {
      tables.clear();
      for (const row of rows || []) {
        const id = Number(row.match_id);
        const list = tables.get(id) || [];
        list.push(row);
        tables.set(id, list);
      }
    },
    upsertMatch,
    getMatch(id) {
      return matches.get(Number(id)) || null;
    },
    listMatches() {
      return [...matches.values()];
    },
    getPlayer(matchId, playerId) {
      return players.get(playerKey(matchId, playerId)) || null;
    },
    getPlayers(matchId) {
      return [...players.values()].filter((p) => Number(p.match_id) === Number(matchId));
    },
    getTables(matchId) {
      return tables.get(Number(matchId)) || [];
    },
    applyEnvelope(raw) {
      let env: HallCacheEnvelope | null | undefined, payload: unknown;
      try {
        env = (typeof raw === "string" ? JSON.parse(raw) : raw) as
          HallCacheEnvelope | null | undefined;
        if (!env?.event) return;
        payload = typeof env.data === "string" ? JSON.parse(env.data) : env.data;
      } catch {
        return;
      }
      if (env.event === "match_metadata") {
        const data = payload as HallMetadataDelta | null | undefined;
        const row = data?.row;
        const map = data?.kind === "award" ? awards : data?.kind === "blinds" ? blinds : null;
        if (map && row?.id != null) {
          const id = Number(row.id);
          if (row.deleted) map.delete(id);
          else map.set(id, row);
        }
        return;
      }
      const data = payload as HallMatchDelta | null | undefined;
      if (env.event === "match_snapshot" && data?.match) {
        const id = Number(data.match.id);
        if (Number(data.sequence || 0) < (sequences.get(id) || 0)) return;
        sequences.set(id, Number(data.sequence || 0));
        upsertMatch(data.match);
        for (const [key, row] of players) if (Number(row.match_id) === id) players.delete(key);
        for (const row of data.players || [])
          players.set(playerKey(row.match_id, row.player_id), row);
        tables.set(id, data.tables || []);
      }
      if (env.event === "match_delete" && data?.id != null) {
        const id = Number(data.id);
        matches.delete(id);
        tables.delete(id);
        sequences.delete(id);
        for (const [key, row] of players) if (Number(row.match_id) === id) players.delete(key);
      }
      if (env.event === "match_upsert" || env.event === "match_state") {
        upsertMatch(data);
      }
      if (env.event === "match_sign" && data) {
        if (data.match_id != null && data.player_id != null) {
          players.set(playerKey(data.match_id, data.player_id), data);
        }
        if (data.id != null && data.championship_name != null) {
          upsertMatch(data);
        }
      }
    },
  };
}

export function createRoomStore(): HallRoomStore {
  let rooms: RoomConfig[] = [];
  return {
    replace(rows) {
      rooms = rows || [];
    },
    list() {
      return rooms;
    },
  };
}
