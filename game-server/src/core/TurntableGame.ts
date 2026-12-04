import type { GameContext, TableContext } from "./game-types.ts";
import type { RoomState, RoomConfig } from "../../../shared/types.ts";
import type { TurntableTable, TurntableSettings, TurntableRules } from "./turntable-types.ts";
import type { BairenEnginePlayerHost } from "./bairen-engine-types.ts";
import { rel } from "../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { BairenGame } = await rel<typeof import("./BairenGame.ts")>(
  import.meta.url,
  "./BairenGame.ts",
  v,
);
const { engine } = await rel<typeof import("./turntable-engine.ts")>(
  import.meta.url,
  "./turntable-engine.ts",
  v,
);
const { roomRules } = await rel<typeof import("./turntable-rules.ts")>(
  import.meta.url,
  "./turntable-rules.ts",
  v,
);

// The five original arcade modules differ only in identity, wheel layout and odds.
// Betting, wallet retry, subscriptions, history and robots remain in public core.
export class TurntableGame extends BairenGame<TurntableTable, TurntableSettings> {
  declare engine: typeof engine;
  declare rulesForRoom: typeof roomRules;
  constructor(config: TurntableSettings) {
    super(config, engine, roomRules);
  }
  extraTableFields(row: RoomConfig) {
    const fields = super.extraTableFields(row) as ReturnType<
      InstanceType<typeof BairenGame>["extraTableFields"]
    > & { rules: TurntableRules };
    return {
      ...fields,
      defaultOuter: fields.rules.defaultOuter.slice(),
      defaultInner: fields.rules.defaultInner.slice(),
      outerIndex: 0,
      innerIndex: 0,
      consecutiveWinCounts: {},
    };
  }
  buildConf(rawTable: RoomState) {
    const table = rawTable as unknown as TurntableTable;
    const conf = super.buildConf(table);
    return { ...conf, hundredSwitch: true, [table.rules.key + "Params"]: conf.hundredParams };
  }
  onMessage(ctx: GameContext, id: number, body: unknown = {}) {
    if (id === 6107) {
      ctx.send(6207, {
        roomType: ctx.table.roomType,
        roomId: ctx.table.roomId,
        playerNum: (ctx.table as unknown as TurntableTable).people,
      });
      return true;
    }
    if (id === 6111) return this.engine.cancelBets(ctx as unknown as BairenEnginePlayerHost, body);
    return super.onMessage(ctx, id, body);
  }
  tick(rawCtx: TableContext) {
    const ctx = rawCtx as unknown as TableContext<TurntableTable>;
    if (!ctx.table.hand) {
      const row = ctx.runtime?.configs?.find(
        (row) =>
          Number(row.game_room_config_id) === Number(ctx.table.rules.gameRoomConfigId) &&
          Number(row.room_type) === Number(ctx.table.roomType),
      );
      const rules = this.rulesForRoom(row || ctx.table.cfg, this.config);
      ctx.table.rules = rules;
      ctx.table.defaultOuter = rules.defaultOuter.slice();
      ctx.table.defaultInner = rules.defaultInner.slice();
    }
    return super.tick(ctx);
  }
}
