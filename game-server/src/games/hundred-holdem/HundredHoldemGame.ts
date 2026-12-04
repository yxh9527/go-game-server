import type { HundredHoldemSettings, HundredHoldemTable } from "./types";
const { BairenGame } = await import("../../core/BairenGame");
const { default: config, roomRules } = await import("./config");
const engine = await import("./engine");
export class HundredHoldemGame extends BairenGame<HundredHoldemTable, HundredHoldemSettings> {
  declare engine: typeof engine;
  declare rulesForRoom: typeof roomRules;
  constructor() {
    super(config, engine, roomRules);
  }
}
export default new HundredHoldemGame();
