import type { HundredMahjongSettings, HundredMahjongTable } from "./types";
import { BairenGame } from "../../core/hundred/bairen/BairenGame";
import config, { roomRules } from "./config";
import * as engine from "./engine";
export class HundredMahjongGame extends BairenGame<HundredMahjongTable, HundredMahjongSettings> {
  declare engine: typeof engine;
  declare rulesForRoom: typeof roomRules;
  constructor() {
    super(config, engine, roomRules);
  }
  override matchesRoomMode(configured: unknown, requested: unknown): boolean {
    // The native client addresses the same Mahjong table by either 0 or 1.
    const row = Number(configured),
      mode = Number(requested ?? this.config.defaultPlayMode);
    return row === mode || ((row === 0 || row === 1) && (mode === 0 || mode === 1));
  }
}
export default new HundredMahjongGame();
