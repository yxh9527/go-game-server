import type { HundredMahjongSettings, HundredMahjongTable } from "./types";
import { BairenGame } from "../../core/BairenGame";
import config, { roomRules } from "./config";
import * as engine from "./engine";
export class HundredMahjongGame extends BairenGame<HundredMahjongTable, HundredMahjongSettings> {
  declare engine: typeof engine;
  declare rulesForRoom: typeof roomRules;
  constructor() {
    super(config, engine, roomRules);
  }
}
export default new HundredMahjongGame();
