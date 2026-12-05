import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import test from "node:test";
import { loadGames } from "../../game-server/src/games/catalog";
import type { CatalogEntry } from "../../game-server/src/games/catalog-types";
import type { GameDefinition } from "../../shared/types";

test("each game directory is reachable through the catalog and owns the configuration its rooms use", async () => {
  const games = new URL("../../game-server/src/games/", import.meta.url);
  const catalog = await loadGames();
  const entries = new Set<CatalogEntry>();
  const configs = new Set<GameDefinition>();
  for (const dir of await readdir(games, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const location = new URL(`${dir.name}/`, games);
    const [{ default: entry }, { default: config }]: [
      { default: CatalogEntry },
      { default: GameDefinition },
    ] = await Promise.all([
      import(new URL("index.ts", location).href),
      import(new URL("config.ts", location).href),
    ]);
    assert.equal(entry.config, config, `${dir.name}: room entry is not using its local config`);
    assert.ok(!configs.has(config), `${dir.name}: shares another game's configuration`);
    configs.add(config);
    entries.add(entry);
    assert.ok(entry.roomTypes.length, `${dir.name}: no routable room types`);
    for (const type of entry.roomTypes)
      assert.equal(
        catalog.byRoomType.get(type),
        entry,
        `${dir.name}: unreachable room type ${type}`,
      );
  }
  assert.deepEqual(entries, new Set(catalog.list));
});
