import type { RoomState } from "../../shared/types";
import type { MahjongTable } from "../../game-server/src/games/mahjong/entry-types";

/** The old registry/seat-view adapters still accept RoomState. Keep that
 * compatibility only at their test calls; retain the concrete table elsewhere. */
export function legacyMahjongTable<T extends MahjongTable>(table: T): T & RoomState {
  return table as T & RoomState;
}
