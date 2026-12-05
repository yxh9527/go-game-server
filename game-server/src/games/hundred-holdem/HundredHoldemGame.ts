import type { HundredHoldemSettings, HundredHoldemTable } from "./types";
import { BairenGame } from "../../core/hundred/bairen/BairenGame";
import config, { roomRules } from "./config";
import * as engine from "./engine";
export class HundredHoldemGame extends BairenGame<HundredHoldemTable, HundredHoldemSettings> {
  declare engine: typeof engine;
  declare rulesForRoom: typeof roomRules;
  constructor() {
    super(config, engine, roomRules);
  }
}
export default new HundredHoldemGame();
