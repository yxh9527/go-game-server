import type { BaccaratTable, BaccaratSettings } from "./types";
import type { RoomState, PlayerSession } from "../../../../shared/types";
import { CardShoeGame } from "../../core/CardShoeGame";
import config from "./config";
import * as engine from "./engine";
import * as history from "./history";
export class BaccaratGame extends CardShoeGame<BaccaratTable, BaccaratSettings> {
  declare config: BaccaratSettings;
  declare engine: typeof engine;
  declare buildConf: (table: RoomState) => ReturnType<typeof engine.roomConf>;
  declare enterSnapshot: (
    table: RoomState,
    session: PlayerSession,
  ) => ReturnType<typeof engine.enterSnapshot>;
  declare multiRoomSnapshot: (
    table: RoomState,
    session: PlayerSession,
  ) => ReturnType<typeof engine.enterSnapshot>;
  constructor() {
    super(config, engine, history);
  }
}
export default new BaccaratGame();
