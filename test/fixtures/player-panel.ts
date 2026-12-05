import type { GameRuntime } from "../../shared/types";
import { createPlayerPanel } from "../../game-server/src/core/history/player-panel";
import { bindRoomGame, createGameReleases } from "../../game-server/src/game-release";
import { loadGames } from "../../game-server/src/games/catalog";

const directory = loadGames().then(games => createGameReleases(games));

export async function createTestPlayerPanel(runtime: GameRuntime) {
  return createPlayerPanel(runtime, (await directory).gameOf);
}

// Hand-built room fixtures follow the production table factory's release binding.
export async function bindTestPanelRoom(table: { roomType?: number }) {
  const game = (await directory).gameOf(table.roomType);
  if (!game) throw new Error(`No game for room type ${table.roomType}`);
  bindRoomGame(table, game);
}
