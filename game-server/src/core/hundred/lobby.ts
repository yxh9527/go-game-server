import type { RoomState, GameRuntime } from "../../../../shared/types";
import type {
  HundredLobbyTable,
  HundredLobbyGame,
  HundredLobbyGameOf,
  HundredLobbyRuntime,
  HundredLobbyInfo,
  HundredLobbyConfig,
  HundredLobbySelection,
  HundredLobbyCard,
} from "./types";
import { canonicalHundredRows } from "../../../../shared/game-server-routing";
// Public hall cards reuse the game's visibility rules, never the raw hand.
const PUBLIC_FIELDS = [
  "state",
  "inning",
  "countDown",
  "ways",
  "boardTypeStats",
  "showdownPokers",
  "showdownTypes",
  "dealPokers",
  "bankerCards",
  "playerCards",
  "defaultOuter",
  "defaultInner",
  "outerIndex",
  "innerIndex",
  "outerValue",
  "innerValue",
  "winningAreas",
  "lostAreas",
  "tieAreas",
  "consecutiveWinCounts",
  "areaOdds",
  "goodRoadInfo",
];

function copyPublicFields(info: HundredLobbyInfo, source: Record<string, unknown>) {
  for (const field of PUBLIC_FIELDS) {
    const value = source[field];
    if (value !== undefined) info[field] = value;
  }
}

export function hundredLobbySnapshot(
  game: HundredLobbyGame,
  rawTable: RoomState,
  now = Date.now(),
): HundredLobbyCard {
  const table = rawTable as unknown as HundredLobbyTable;
  const snapshot = game.enterSnapshot!(table as RoomState, { userId: 0, wallet: 0 }) as Record<
    string,
    unknown
  >;
  const remaining = Number(table.phaseEndsAt) - now;
  const countDown = Number.isFinite(remaining) ? Math.max(0, remaining) : 0;
  const info: HundredLobbyInfo = {
    roomId: table.roomId,
    roomType: table.roomType,
    playMode: table.playMode,
  };
  copyPublicFields(info, snapshot);
  info.countDown = countDown;
  if (info.ways && game.lobbyWays) info.ways = game.lobbyWays(info.ways);
  const vip = game.lobbyVipTableData?.(rawTable);
  return {
    gameRoomConfigId: Number(table.cfg.game_room_config_id),
    roomType: Number(table.roomType),
    roomIndex: Number(table.cfg.room_index || 0),
    roomId: Number(table.roomId),
    gameStatus: Number.isFinite(Number(snapshot.state)) ? Number(snapshot.state) : 0,
    gameStatusStartTime: now,
    gameStatusDuration: countDown,
    serverNow: now,
    ...(vip
      ? {
          vipTableData: {
            bg: vip.bg,
            dealer: vip.dealer,
            ...(vip.hostUid !== undefined ? { hostUid: vip.hostUid } : {}),
          },
        }
      : {}),
    extendInfo: JSON.stringify(info),
  };
}

export function listHundredLobbyRooms(
  rawRuntime: GameRuntime,
  gameOf: HundredLobbyGameOf,
  agentId: number,
  selection: HundredLobbySelection = {},
): HundredLobbyCard[] {
  const runtime = rawRuntime as unknown as HundredLobbyRuntime;
  const now = Date.now();
  return canonicalHundredRows(
    runtime.configs || [],
    runtime.registry.tables?.values() || [],
    agentId,
  )
    .filter(
      (row) =>
        Number(row.state ?? 1) === 1 &&
        (selection.gameType == null || Number(row.game_type) === Number(selection.gameType)) &&
        (selection.roomType == null || Number(row.room_type) === Number(selection.roomType)),
    )
    .flatMap((row) => {
      const roomType = Number(row.room_type);
      const game = gameOf(roomType);
      if (game?.kind !== "hundred") return [];
      const roomId = Number(row.game_room_config_id) * 10000 + Number(row.room_index || 0);
      const table = runtime.registry.getTable(roomId, agentId, game.id);
      if (table) {
        const bound = gameOf(roomType, table);
        return bound?.kind === "hundred" ? [hundredLobbySnapshot(bound, table, now)] : [];
      }
      // Configuration-only preview: reading the hall must not start a game,
      // allocate a live room, shuffle a shoe or register a visitor.
      const config = game.config as HundredLobbyConfig;
      const info: HundredLobbyInfo = {
        roomId,
        roomType: Number(row.room_type),
        playMode: Number(row.play_mode ?? config.defaultPlayMode),
        state: 0,
        countDown: 0,
        ways: config.initialWays?.() || {
          1: { ways: [] },
          2: { ways: [] },
        },
      };
      if (game.lobbyPreview) copyPublicFields(info, game.lobbyPreview(row));
      if (info.ways && game.lobbyWays) info.ways = game.lobbyWays(info.ways);
      return [
        {
          gameRoomConfigId: Number(row.game_room_config_id),
          roomType: Number(row.room_type),
          roomIndex: Number(row.room_index || 0),
          roomId,
          gameStatus: 0,
          gameStatusStartTime: now,
          gameStatusDuration: 0,
          serverNow: now,
          extendInfo: JSON.stringify(info),
        },
      ];
    });
}
