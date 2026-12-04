import type { CatalogAdoptionContext, CatalogAdoptionRuntime } from "./catalog-adoption-types.ts";
import type { RoomState } from "../../../shared/types.ts";
import { rel } from "../rel.ts";
import type { GameCatalog, CatalogEntry, CatalogModule } from "./catalog-types.ts";

const GAME_ENTRIES = [
  "./holdem/index.ts",
  "./baccarat/index.ts",
  "./dragon-tiger/index.ts",
  "./ggl-mjhl/index.ts",
  "./ggl-queen/index.ts",
  "./zjh/index.ts",
  "./niuniu/index.ts",
  "./sss/index.ts",
  "./blackjack/index.ts",
  "./sgay/index.ts",
  "./mahjong/index.ts",
  "./hundred-holdem/index.ts",
  "./hundred-zjh/index.ts",
  "./hundred-niuniu/index.ts",
  "./hundred-blackjack/index.ts",
  "./hundred-mahjong/index.ts",
  "./arcade-bcbm/index.ts",
  "./arcade-slwh/index.ts",
  "./arcade-fqzs/index.ts",
  "./arcade-mjzl/index.ts",
  "./arcade-qwby/index.ts",
];

export async function loadGames(version: string | number | undefined): Promise<GameCatalog> {
  // The fixed entry list is an internal cross-game adapter boundary. Concrete
  // wrappers retain their own types; this does not validate arbitrary modules.
  const mods = await Promise.all(
    GAME_ENTRIES.map((spec) => rel<CatalogModule>(import.meta.url, spec, version)),
  );
  const list = mods.map((mod) => mod.default);
  const byRoomType = new Map<number, CatalogEntry>();
  for (const game of list) {
    for (const roomType of game.roomTypes) {
      byRoomType.set(Number(roomType), game);
    }
  }
  return { list, byRoomType };
}

export function gameOf(games: GameCatalog, roomType: unknown): CatalogEntry | null {
  return games.byRoomType.get(Number(roomType)) || null;
}

export function adoptGameRooms({
  runtime: rawRuntime,
  gameOf,
  playerPanel,
  features,
}: CatalogAdoptionContext): void {
  const runtime = rawRuntime as unknown as CatalogAdoptionRuntime;
  for (const table of runtime.registry.tables.values()) {
    playerPanel.syncRoomBots(table);
    if (table.kind === "slots") table.config = gameOf(table.roomType)!.config;
    if (["zjh", "niuniu", "sss", "blackjack", "sgay", "mahjong"].includes(table.gameId)) {
      // Refresh only room policy; preserve the resident hand, seats and clocks.
      table.roomRules = gameOf(table.roomType)!.roomPolicy!(table as RoomState);
    }
    if (
      table.gameId === "holdem" &&
      Number(table.roomType) === 19 &&
      Number(table.cfg?.play_mode || 0) === 0
    ) {
      // Adopt the corrected wire mode without replacing the live room/hand.
      table.playMode = 1;
    }
    if (table.kind === "normal") {
      features.initializeRoomStats(table);
      features.syncMembers(table);
    }
  }
}
