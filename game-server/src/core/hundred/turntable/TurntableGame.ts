import type { GameContext, TableContext } from "../../game-types";
import type { RoomState, RoomConfig } from "../../../../../shared/types";
import type { TurntableTable, TurntableSettings, TurntableRules } from "./types";
import type { BairenEnginePlayerHost, BairenEntryEngine } from "../bairen/types";
import { BairenGame } from "../bairen/BairenGame";
import type { roomRules, lobbyWays as formatLobbyWays } from "./rules";

interface TurntableEntryEngine extends BairenEntryEngine {
  cancelBets(ctx: BairenEnginePlayerHost, request: unknown): Promise<boolean>;
}

export class TurntableGame<Engine extends TurntableEntryEngine = TurntableEntryEngine>
  extends BairenGame<TurntableTable, TurntableSettings> {
  declare engine: Engine;
  declare rulesForRoom: typeof roomRules;
  readonly lobbyWays: typeof formatLobbyWays;
  constructor(
    config: TurntableSettings,
    engine: Engine,
    rulesForRoom: typeof roomRules,
    lobbyWays: typeof formatLobbyWays,
  ) {
    super(config, engine, rulesForRoom);
    this.lobbyWays = lobbyWays;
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
  lobbyPreview(row: RoomConfig) {
    const { defaultOuter, defaultInner } = this.rulesForRoom(row, this.config);
    return { defaultOuter, defaultInner };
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
