import { rel } from "../../rel.ts";
import type { HundredBlackjackSettings, HundredBlackjackTable } from "./types.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { BairenGame } = await rel<typeof import("../../core/BairenGame.ts")>(
  import.meta.url,
  "../../core/BairenGame.ts",
  v,
);
const { default: config, roomRules } = await rel<typeof import("./config.ts")>(
  import.meta.url,
  "./config.ts",
  v,
);
const engine = await rel<typeof import("./engine.ts")>(import.meta.url, "./engine.ts", v);
export class HundredBlackjackGame extends BairenGame<
  HundredBlackjackTable,
  HundredBlackjackSettings
> {
  declare engine: typeof engine;
  declare rulesForRoom: typeof roomRules;
  constructor() {
    super(config, engine, roomRules);
  }
}
export default new HundredBlackjackGame();
