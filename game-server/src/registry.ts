import type { RoomState, PlayerSession, GameRegistry, RoomConfig } from "../../shared/types";
export function createRegistry(): GameRegistry {
  const tables = new Map<string, RoomState>();
  const sessions = new Map<object, PlayerSession>();
  const roomManager = new Map<number, Map<string, Map<number, RoomState>>>();

  const keyOf = (agentId: number | undefined, gameId: string | undefined, roomId: number) =>
    `${Number(agentId) || 0}:${String(gameId || "unknown")}:${Number(roomId) || 0}`;
  function resolveTable(roomId: number, agentId?: number, gameId?: string): RoomState | null {
    if (agentId != null && gameId != null)
      return tables.get(keyOf(agentId, gameId, roomId)) || null;
    if (agentId != null) {
      const suffix = `:${Number(roomId) || 0}`;
      for (const [key, table] of tables)
        if (key.startsWith(`${Number(agentId) || 0}:`) && key.endsWith(suffix)) return table;
      return null;
    }
    const suffix = `:${Number(roomId) || 0}`;
    for (const [key, table] of tables) if (key.endsWith(suffix)) return table;
    return null;
  }

  function addToRoomManager(table: RoomState) {
    const agentId = Number(table.agentId) || 0;
    const gameId = String(table.gameId || "unknown");
    let games = roomManager.get(agentId);
    if (!games) {
      games = new Map<string, Map<number, RoomState>>();
      roomManager.set(agentId, games);
    }
    let rooms = games.get(gameId);
    if (!rooms) {
      rooms = new Map<number, RoomState>();
      games.set(gameId, rooms);
    }
    rooms.set(Number(table.roomId), table);
  }

  function removeFromRoomManager(table: RoomState) {
    const agentId = Number(table.agentId) || 0;
    const games = roomManager.get(agentId);
    const rooms = games?.get(String(table.gameId || "unknown"));
    rooms?.delete(Number(table.roomId));
    if (rooms && rooms.size === 0) games?.delete(String(table.gameId || "unknown"));
    if (games && games.size === 0) roomManager.delete(agentId);
  }

  return {
    tables,
    sessions,
    roomManager,
    getTable(roomId: number, agentId?: number, gameId?: string): RoomState | null {
      return resolveTable(roomId, agentId, gameId);
    },
    setTable<T extends RoomState>(roomId: number, table: T, agentId?: number, gameId?: string): T {
      if (agentId != null) table.agentId = Number(agentId) || 0;
      if (gameId != null) table.gameId = gameId;
      const key = keyOf(table.agentId, table.gameId, roomId);
      const previous = tables.get(key);
      if (previous) removeFromRoomManager(previous);
      tables.set(key, table);
      addToRoomManager(table);
      return table;
    },
    removeTable(roomId: number, agentId?: number, gameId?: string): RoomState | null {
      const table = resolveTable(roomId, agentId, gameId);
      if (!table) return null;
      for (const rows of [table.history, table.mahjongHistory, table.hundredHistory])
        if (Array.isArray(rows)) rows.length = 0;
      tables.delete(keyOf(table.agentId, table.gameId, roomId));
      removeFromRoomManager(table);
      return table;
    },
    listAgentGameRooms(agentId: number, gameId?: string): RoomState[] {
      const games = roomManager.get(Number(agentId) || 0);
      if (gameId != null) return [...(games?.get(String(gameId))?.values() || [])];
      return [...(games?.values() || [])].flatMap((rooms) => [...rooms.values()]);
    },
    findRoom(agentId: number, gameId: string, roomId: number): RoomState | null {
      return (
        roomManager
          .get(Number(agentId) || 0)
          ?.get(String(gameId))
          ?.get(Number(roomId)) || null
      );
    },
    listByRoomType(roomType: number): RoomState[] {
      return [...tables.values()].filter((item) => Number(item.roomType) === Number(roomType));
    },
    bind<T extends PlayerSession>(ws: object, session: T): T {
      sessions.set(ws, session);
      return session;
    },
    session(ws: object): PlayerSession | null {
      return sessions.get(ws) || null;
    },
    drop(ws: object): PlayerSession | null {
      const session = sessions.get(ws);
      sessions.delete(ws);
      return session || null;
    },
  };
}

export function findConfig(
  configs: readonly RoomConfig[] | undefined,
  roomId: number,
  roomType: number,
): RoomConfig | null {
  const id = Number(roomId);
  const cfgId = Math.floor(id / 10000);
  const roomIndex = id % 10000;
  return (
    (configs || []).find(
      (row) => Number(row.game_room_config_id) === cfgId && Number(row.room_index) === roomIndex,
    ) ||
    (configs || []).find((row) => Number(row.game_room_config_id) === cfgId) ||
    (configs || []).find((row) => Number(row.room_type) === Number(roomType)) ||
    null
  );
}
