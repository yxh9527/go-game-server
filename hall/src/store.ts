import type { RoomConfig } from "../../shared/types.ts";
import type {
  HallMatchRow,
  HallMatchPlayerRow,
  HallMatchTableRow,
  HallMetadataRow,
  HallMetadataRows,
  HallMetadataDelta,
  HallCacheEnvelope,
  HallMatchDelta,
  HallMetadataInput,
  HallMetadataTarget,
  HallMetadataAccess,
  HallMatchStore,
  HallMatchStoreCore,
  HallRoomStore,
} from "./store-types.ts";
// Attach metadata in place: resident subscriptions and snapshot sequence checks
// must survive upgrades from the previous store implementation.
export function attachMatchMetadata<T extends HallMetadataInput>(store: T): T & HallMetadataAccess;
export function attachMatchMetadata(
  store: HallMetadataInput,
): HallMetadataInput & HallMetadataAccess {
  const key = Symbol.for("gogame.match.metadata");
  if ((store as HallMetadataTarget)[key]) return store as HallMetadataInput & HallMetadataAccess;
  const resident = ((store as HallMetadataTarget)[key] ||= {
    awards: new Map<number, HallMetadataRow>(),
    blinds: new Map<number, HallMetadataRow>(),
    apply: store.applyEnvelope?.bind(store),
  });
  const { awards, blinds } = resident;
  store.replaceMetadata = ({ awards: nextAwards, blinds: nextBlinds }: HallMetadataRows) => {
    for (const [map, rows] of [
      [awards, nextAwards],
      [blinds, nextBlinds],
    ] as const) {
      if (!rows) continue;
      map.clear();
      for (const row of rows) map.set(Number(row.id), row);
    }
  };
  store.getAward = (id) => awards.get(Number(id));
  store.getBlinds = (id) => blinds.get(Number(id));
  const apply = resident.apply;
  store.applyEnvelope = (raw) => {
    let envelope: HallCacheEnvelope | null | undefined, data: HallMetadataDelta | null | undefined;
    try {
      envelope = (typeof raw === "string" ? JSON.parse(raw) : raw) as
        HallCacheEnvelope | null | undefined;
      if (envelope?.event !== "match_metadata") return apply?.(raw);
      data = (typeof envelope.data === "string" ? JSON.parse(envelope.data) : envelope.data) as
        HallMetadataDelta | null | undefined;
    } catch {
      return;
    }
    const map = data?.kind === "award" ? awards : data?.kind === "blinds" ? blinds : null;
    if (map && data!.row?.id != null) {
      if (data!.row.deleted) map.delete(Number(data!.row.id));
      else map.set(Number(data!.row.id), data!.row);
    }
  };
  return store as HallMetadataInput & HallMetadataAccess;
}

export function createMatchStore(): HallMatchStore {
  const matches = new Map<number, HallMatchRow>();
  const players = new Map<string, HallMatchPlayerRow>();
  const tables = new Map<number, HallMatchTableRow[]>();
  const sequences = new Map<number, number>();

  function playerKey(matchId: unknown, playerId: unknown): string {
    return `${matchId}:${playerId}`;
  }

  return attachMatchMetadata({
    supportsTournamentSnapshots: true,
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
    upsertMatch(row) {
      if (!row || row.id == null) {
        return;
      }
      matches.set(Number(row.id), row);
    },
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
      let env: HallCacheEnvelope | null | undefined;
      try {
        env = (typeof raw === "string" ? JSON.parse(raw) : raw) as
          HallCacheEnvelope | null | undefined;
      } catch {
        return;
      }
      if (!env || !env.event) {
        return;
      }
      let data = env.data as HallMatchDelta | string | null | undefined;
      if (typeof data === "string") {
        try {
          data = JSON.parse(data as string) as HallMatchDelta | null | undefined;
        } catch {
          return;
        }
      }
      if (env.event === "match_snapshot" && data?.match) {
        const id = Number(data.match.id);
        if (Number(data.sequence || 0) < (sequences.get(id) || 0)) return;
        sequences.set(id, Number(data.sequence || 0));
        this.upsertMatch(data.match);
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
        this.upsertMatch(data);
      }
      if (env.event === "match_sign" && data) {
        if (data.match_id != null && data.player_id != null) {
          players.set(playerKey(data.match_id, data.player_id), data);
        }
        if (data.id != null && data.championship_name != null) {
          this.upsertMatch(data);
        }
      }
    },
  } satisfies HallMatchStoreCore);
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
