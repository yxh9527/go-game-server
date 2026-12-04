import { rel } from "../../rel.ts";
import type { RoomConfig, RoomState, PlayerSession } from "../../../../shared/types.ts";
import type { DragonTigerTable, DragonTigerSettings } from "./types.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { CardShoeGame } = await rel<typeof import("../../core/CardShoeGame.ts")>(
  import.meta.url,
  "../../core/CardShoeGame.ts",
  v,
);
const { default: config } = await rel<typeof import("./config.ts")>(
  import.meta.url,
  "./config.ts",
  v,
);
const engine = await rel<typeof import("./engine.ts")>(import.meta.url, "./engine.ts", v);
const history = await rel<typeof import("../../core/hundred-card-history.ts")>(
  import.meta.url,
  "../../core/hundred-card-history.ts",
  v,
);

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
