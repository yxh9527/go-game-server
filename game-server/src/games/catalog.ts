import type { GameCatalog, CatalogEntry } from "./catalog-types";

export async function loadGames(): Promise<GameCatalog> {
  const mods = await Promise.all([
    import("./holdem/index"),
    import("./baccarat/index"),
    import("./dragon-tiger/index"),
    import("./ggl-mjhl/index"),
    import("./ggl-queen/index"),
    import("./zjh/index"),
    import("./niuniu/index"),
    import("./sss/index"),
    import("./blackjack/index"),
    import("./sgay/index"),
    import("./mahjong/index"),
    import("./hundred-holdem/index"),
    import("./hundred-zjh/index"),
    import("./hundred-niuniu/index"),
    import("./hundred-blackjack/index"),
    import("./hundred-mahjong/index"),
    import("./arcade-bcbm/index"),
    import("./arcade-slwh/index"),
    import("./arcade-fqzs/index"),
    import("./arcade-mjzl/index"),
    import("./arcade-qwby/index"),
  ]);
  // Each concrete game owns its table types; dispatch uses their common contract.
  const list = mods.map((mod) => mod.default) as unknown as CatalogEntry[];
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
