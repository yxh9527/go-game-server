import type { GameRuntime } from "../types";
export interface FinanceGameRoute {
  gameType: number;
  roomType: number;
  number: number;
  symbol: string;
  state: number;
  isFrozen: number;
}
export interface FinanceRouteIndex {
  resolve(number: unknown): Readonly<FinanceGameRoute>;
  list(): Readonly<FinanceGameRoute>[];
}
export interface FinanceRoomConfig {
  game_number?: unknown;
  game_type?: unknown;
  room_type?: unknown;
  game_room_config_id?: unknown;
  finance_level?: unknown;
}
// Room configurations carry the gp_game.number selected by trusted data-center
// configuration. Client game categories and room types are descriptive metadata.
const fail = (message: string) =>
  Object.assign(new Error(message), { code: "GAME_ROUTE_INVALID", status: 503 });
function positive(value: unknown, name: string): number {
  if (typeof value !== "number" && !(typeof value === "string" && /^\d+$/.test(value)))
    throw fail("Invalid " + name);
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0 || number > 0xffffffff)
    throw fail("Invalid " + name);
  return number;
}
export function createGameRouteIndex(rows: unknown): Readonly<FinanceRouteIndex> {
  if (!Array.isArray(rows)) throw fail("Game routes must be an array");
  const byNumber = new Map<number, Readonly<FinanceGameRoute>>();
  for (const entry of rows) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw fail("Invalid game route");
    const row = entry as Record<string, unknown>;
    const gameType = positive(row.gameType, "client gameType"),
      roomType = positive(row.roomType, "roomType"),
      number = positive(row.number, "gp_game.number");
    const symbol = typeof row.symbol === "string" ? row.symbol.trim() : "";
    if (!symbol) throw fail("Game route has no pool symbol");
    if (byNumber.has(number))
      throw fail("Game number is shared by multiple client routes: " + number);
    const state = Number(row.state);
    if (![1, 2].includes(state) || ![0, 1].includes(Number(row.isFrozen)))
      throw fail("Invalid game availability");
    const route = Object.freeze({
      gameType,
      roomType,
      number,
      symbol,
      state,
      isFrozen: Number(row.isFrozen),
    });
    byNumber.set(number, route);
  }
  return Object.freeze({
    resolve(number: unknown): Readonly<FinanceGameRoute> {
      const gameNumber = positive(number, "gg_room_config.game_number"),
        route = byNumber.get(gameNumber);
      if (!route)
        throw Object.assign(new Error("Game route is not configured: " + gameNumber), {
          code: "GAME_ROUTE_MISSING",
          status: 503,
        });
      if (route.state !== 1 || route.isFrozen !== 0)
        throw Object.assign(new Error("Game is under maintenance"), {
          code: "GAME_FROZEN",
          status: 503,
        });
      return route;
    },
    list() {
      return [...byNumber.values()];
    },
  });
}

// Room configuration is supplied by data-center, never by the browser's body.
export function resolveRoomGameRoute(
  index: FinanceRouteIndex | null | undefined,
  config: FinanceRoomConfig | undefined,
): Readonly<FinanceGameRoute> | null {
  if (!index) return null;
  if (!config) throw fail("Trusted room configuration is missing");
  return index.resolve(config.game_number);
}

export function bindRoundGameRoute(
  round: object,
  index: FinanceRouteIndex | null | undefined,
  config: FinanceRoomConfig | undefined,
): Readonly<FinanceGameRoute> | null {
  if (!round || typeof round !== "object") throw fail("Round state is missing");
  const existing = (round as { financeGame?: Readonly<FinanceGameRoute> }).financeGame;
  if (existing) {
    if (
      existing.number !== Number(config?.game_number) ||
      existing.roomType !== Number(config?.room_type)
    )
      throw fail("Existing round belongs to a different game");
    return existing;
  }
  const route = resolveRoomGameRoute(index, config);
  if (route) Object.defineProperty(round, "financeGame", { value: route, enumerable: true });
  return route;
}

export async function loadGameRoutes(runtime: GameRuntime): Promise<FinanceRouteIndex | null> {
  if (runtime.env !== "prod" || !runtime.rpc) return null;
  if (typeof runtime.rpc.lobby?.listFinanceGames !== "function")
    throw fail("Data-center financial game catalogue is unavailable");
  return createGameRouteIndex(await runtime.rpc.lobby.listFinanceGames());
}
