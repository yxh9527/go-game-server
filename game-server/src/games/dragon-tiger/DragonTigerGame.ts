import type { RoomConfig, RoomState, PlayerSession } from "../../../../shared/types";
import type { DragonTigerTable, DragonTigerSettings } from "./types";
const { CardShoeGame } = await import("../../core/CardShoeGame");
const { default: config } = await import("./config");
const engine = await import("./engine");
const history = await import("../../core/hundred-card-history");

export class DragonTigerGame extends CardShoeGame<DragonTigerTable, DragonTigerSettings> {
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
    return {
      ...super.extraTableFields(row),
      totalBetsByArea: engine.emptyAreas(this.config.odds, Number(row?.play_mode || 0)),
    };
  }
}
export default new DragonTigerGame();
