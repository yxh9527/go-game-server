import type { RoomConfig, RoomState, PlayerSession } from "../../../../shared/types";
import type { DragonTigerTable, DragonTigerSettings } from "./types";
import { CardShoeGame } from "../../core/hundred/card-shoe/CardShoeGame";
import config from "./config";
import * as engine from "./engine";
import * as history from "../../core/hundred/card-shoe/history";
import { fixedAreaSmartBet } from "../../core/hundred/fixed-area-smart-bet";

export class DragonTigerGame extends CardShoeGame<DragonTigerTable, DragonTigerSettings> {
  readonly smartBet = fixedAreaSmartBet(this);
  declare config: DragonTigerSettings;
  declare engine: typeof engine;
  declare buildConf: (table: RoomState) => ReturnType<typeof engine.roomConf>;
  declare enterSnapshot: (
    table: RoomState,
    session: PlayerSession,
  ) => ReturnType<typeof engine.enterSnapshot>;
  declare multiRoomSnapshot: (
    table: RoomState,
    session: PlayerSession,
  ) => ReturnType<typeof engine.multiRoomSnapshot>;
  constructor() {
    super(config, engine, history);
  }
  extraTableFields(row: RoomConfig) {
    const fields = super.extraTableFields(row);
    return {
      ...fields,
      totalBetsByArea: engine.emptyAreas(this.config.odds, fields.playMode),
    };
  }
}
export default new DragonTigerGame();
