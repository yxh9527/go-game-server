import { rel } from "../../rel.ts";
import type { BaccaratTable, BaccaratSettings } from "./types.ts";
import type { RoomState, PlayerSession } from "../../../../shared/types.ts";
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
const history = await rel<typeof import("./history.ts")>(import.meta.url, "./history.ts", v);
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
