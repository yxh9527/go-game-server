import type { RoomConfig } from "../../../../shared/types.ts";
import type {
  NiuniuTable,
  NiuniuMember,
  NiuniuGameContext,
  NiuniuTableContext,
  NiuniuRoomRules,
  NiuniuAutoRequest,
  NiuniuCreatedTable,
  NiuniuRoomInfo,
} from "./types.ts";
import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { SeatGame } = await rel<typeof import("../../core/SeatGame.ts")>(
  import.meta.url,
  "../../core/SeatGame.ts",
  v,
);
const { default: config, roomRules } = await rel<typeof import("./config.ts")>(
  import.meta.url,
  "./config.ts",
  v,
);
const { SEND, PUSH } = await rel<typeof import("./messages.ts")>(
  import.meta.url,
  "./messages.ts",
  v,
);
const engine = await rel<typeof import("./engine.ts")>(import.meta.url, "./engine.ts", v);
const { queryNativeHistory } = await rel<typeof import("../../core/game-history.ts")>(
  import.meta.url,
  "../../core/game-history.ts",
  v,
);

function isAutoRequest(
  body: Record<string, unknown>,
  rules: NiuniuRoomRules,
): body is Record<string, unknown> & NiuniuAutoRequest {
  return (
    ["specialGrabBank", "tenGrabBank"].every(
      (key) =>
        typeof body[key] === "number" &&
        Number.isSafeInteger(body[key]) &&
        body[key] >= 0 &&
        body[key] <= rules.grabBankerMax,
    ) &&
    ["specialMultiple", "tenMultiple"].every(
      (key) => typeof body[key] === "number" && rules.bettingMultiples.includes(body[key]),
    ) &&
    ["stopLoseAmt", "stopWinAmt"].every(
      (key) =>
        body[key] == null ||
        (typeof body[key] === "number" && Number.isFinite(body[key]) && body[key] >= 0),
    )
  );
}

export class NiuniuGame extends SeatGame<NiuniuTable> {
  declare config: typeof config;
  // These views are supplied by the inherited factory and virtual extra fields.
  declare createTable: (
    roomId: number,
    roomType: number,
    roomRow: RoomConfig,
  ) => NiuniuCreatedTable;
  declare roomInfo: (table: NiuniuTable) => NiuniuRoomInfo;
  constructor() {
    super(config);
  }
  extraTableFields(row: RoomConfig) {
    const rules = roomRules(row);
    return {
      roomRules: rules,
      ante: rules.ante,
      carryMin: rules.carryMin,
      playMode: rules.playMode,
      history: [],
    };
  }
  roomPolicy(table: NiuniuTable) {
    return roomRules(table.cfg, table);
  }
  params(table: NiuniuTable) {
    const rules = table.hand?.rules || table.roomRules;
    return {
      ...rules,
      playerCount: rules.maxPeople,
      gameTime: 28800,
      observed: true,
      autoCreate: true,
      carryDefault: rules.carryMin,
      carryMax: -1,
    };
  }
  buildConf(table: NiuniuTable) {
    const maxPeople: number = this.maxPeople(table);
    return {
      roomType: "qznn",
      qznnParams: this.params(table),
      playMode: table.playMode,
      gameRoomConfigId: Number(table.cfg!.game_room_config_id),
      maxPeople,
      disusePoint: table.roomRules.disusePoint,
      allowCarryOut: true,
      hundredSwitch: false,
    };
  }
  extraRoomInfo(table: NiuniuTable) {
    return {
      qznn: this.params(table),
      playMode: table.playMode,
      gameState: engine.gameState(table),
      laiZi: engine.laiZiValue(table),
      disusePoint: table.roomRules.disusePoint,
      allowCarryOut: true,
      chatHistory: [],
      roomClassification: Number(table.cfg!.room_classification) || 2,
    };
  }
  // Existing banker liabilities remain attached to the funded chair until the
  // hand settles. Shared SeatGame owns delayed cash-out and persistence.
  holdSeatUntilRoundEnd(table: NiuniuTable, member: Pick<NiuniuMember, "uid">): boolean {
    return table.hand?.players.some((p) => p.uid === member.uid) || false;
  }
  onLoginRoom(ctx: NiuniuGameContext): void {
    // Original scene LateInit sends 2111 before its asynchronous spine skin
    // finishes. During hydration use snapshots instead of a start animation.
    ctx.session.niuniuHydrateUntil = Date.now() + 2000;
    super.onLoginRoom(ctx);
  }
  onPlayingSnapshot(ctx: NiuniuGameContext): void {
    engine.pushSnapshot(ctx.send, ctx.table, ctx.session);
  }
  onMessage(
    ctx: NiuniuGameContext,
    id: number,
    body: Record<string, unknown> = {},
  ): boolean | Promise<boolean> {
    const common = super.onMessage(ctx, id, body);
    if (common) return common;
    const uid = ctx.session.userId;
    if (id === SEND.GRAB) return engine.grab(ctx.io, ctx.table, uid, body.count);
    if (id === SEND.BET) return engine.bet(ctx.io, ctx.table, uid, body.multiple);
    if (id === SEND.SHOW) return engine.show(ctx.io, ctx.table, uid);
    if (id === SEND.COMBINE) return engine.combine(ctx.io, ctx.table, uid);
    if (id === SEND.START) {
      this.queueStart(ctx.table);
      return true;
    }
    if (id === SEND.HISTORY) {
      if (ctx.runtime?.env === "prod")
        return queryNativeHistory(ctx, body).then((data: unknown) => {
          ctx.send(PUSH.HISTORY, data);
          return true;
        });
      ctx.send(PUSH.HISTORY, engine.historyPayload(ctx.table, body, uid));
      return true;
    }
    if (id === SEND.AUTO) {
      const m = ctx.table.members.find((p) => p.uid === uid);
      if (!m) return false;
      if (body.op === 1) {
        const r = ctx.table.roomRules;
        if (!isAutoRequest(body, r)) return false;
        m.niuniuAuto = { ...body, status: 1, startPoint: m.point };
      } else if (body.op === 2 && m.niuniuAuto) m.niuniuAuto.status = 0;
      ctx.send(PUSH.AUTO, { ...(m.niuniuAuto || {}), status: m.niuniuAuto?.status || 0 });
      ctx.io.broadcast(PUSH.AUTO_STATUS, { uid, status: m.niuniuAuto?.status || 0 });
      return true;
    }
    return false;
  }
  startRound(ctx: NiuniuTableContext): void {
    return engine.begin(ctx.io, ctx.table);
  }
  playTick(ctx: NiuniuTableContext, now: number): void {
    return engine.tick(ctx.io, ctx.table, now);
  }
}
export default new NiuniuGame();
