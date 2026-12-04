import type {
  HundredSettings,
  HundredTable,
  HundredCreatedTable,
  HundredContext,
  HundredClockContext,
  HundredRequest,
  HundredBet,
  HundredSnapshot,
} from "./hundred-types.ts";
import type { RoomConfig } from "../../../shared/types.ts";
import type { GameContext, TableContext } from "./game-types.ts";
import type { RoomState, PlayerSession } from "../../../shared/types.ts";
import { rel } from "../rel.ts";
const version = new URL(import.meta.url).searchParams.get("v") || "0";
const { SEND, PUSH } = await rel<typeof import("../messages.ts")>(
  import.meta.url,
  "../messages.ts",
  version,
);
const { debit, walletOf, walletSucceeded } = await rel<typeof import("../wallet/index.ts")>(
  import.meta.url,
  "../wallet/index.ts",
  version,
);
const { scoreAmount, validWager, checkedTotal, beforeWagerDeadline } = await rel<
  typeof import("./wager.ts")
>(import.meta.url, "./wager.ts", version);
const { canAddHundredBettor } = await rel<typeof import("../../../shared/cash-limits.ts")>(
  import.meta.url,
  "../../../shared/cash-limits.ts",
  version,
);
const { wagerFinance } = await rel<typeof import("./hundred-finance.ts")>(
  import.meta.url,
  "./hundred-finance.ts",
  version,
);
const { GameBase } = await rel<typeof import("./GameBase.ts")>(
  import.meta.url,
  "./GameBase.ts",
  version,
);
const robots = await rel<typeof import("./robot.ts")>(import.meta.url, "./robot.ts", version);
const { configuredHundredRooms } = await rel<typeof import("./hundred-subscriptions.ts")>(
  import.meta.url,
  "./hundred-subscriptions.ts",
  version,
);

export interface HundredGame {
  robotsEnabled?(table: RoomState): boolean;
  beforeTick?(ctx: TableContext): void | Promise<unknown>;
}
export class HundredGame extends GameBase<RoomState> {
  declare config: HundredSettings;
  constructor(config: HundredSettings) {
    super(config);
  }
  createTable(roomId: number, roomType: number, roomRow: RoomConfig): HundredCreatedTable {
    // Concrete games apply their extra fields here. The shared registry still
    // supplies a legacy context; internal views retain the same room object.
    return {
      ...super.createTable(roomId, roomType, roomRow),
      people: 0,
      inning: 1,
      state: this.betState(),
      roomIndex: Number(roomRow?.room_index ?? 1),
      playerBets: new Map<number, HundredBet[]>(),
      playerSessions: new Map<number, import("./seat-funding-types.ts").SeatFundingSession>(),
      visitors: new Set<number>(),
      totalBetsByArea: this.createAreas(),
      tick: 0,
      ...this.extraTableFields(roomRow),
    } as unknown as HundredCreatedTable;
  }

  extraTableFields(_roomRow: RoomConfig) {
    return {};
  }

  createAreas(): HundredBet[] | Record<number, number> {
    return [];
  }

  betState() {
    return 2;
  }

  enter(rawTable: RoomState, session: PlayerSession) {
    const table = rawTable as unknown as HundredTable;
    table.visitors ||= new Set();
    table.playerSessions ||= new Map();
    const uid = Number(session.userId);
    if (!table.visitors.has(uid)) {
      table.visitors.add(uid);
      table.people += 1;
    }
    table.playerSessions.set(uid, session as import("./seat-funding-types.ts").SeatFundingSession);
  }

  betOptions(rawTable: RoomState) {
    const table = rawTable as unknown as HundredTable;
    const odds = table.rules?.betAreaOdds || this.config.odds || {};
    const ids: number[] = Array.isArray(table.totalBetsByArea)
      ? table.totalBetsByArea.map((row: HundredBet) => row.areaId)
      : Object.keys(table.totalBetsByArea || {}).map(Number);
    const areas = ids
      .map((areaId) => ({ areaId, odds: Number(odds[areaId] ?? 1) }))
      .filter(
        (area) => !this.config.rejectZeroOdds || (Number.isFinite(area.odds) && area.odds > 0),
      );
    return {
      minBet: Number(
        table.cfg?.hundred_min_bet ?? table.rules?.minBet ?? this.config.minBet ?? 100,
      ),
      maxBet: Number(
        table.cfg?.hundred_max_bet ?? table.rules?.maxBet ?? this.config.defaultMaxBet ?? 100000000,
      ),
      areas,
    };
  }

  tickRobots(rawCtx: TableContext, now: number = Date.now(), rng = Math.random) {
    const ctx = rawCtx as unknown as HundredContext;
    if (this.robotsEnabled?.(ctx.table) === false) return;
    robots.tickHundredRoom(
      this as unknown as import("./robot-types.ts").HundredRobotGame,
      ctx as unknown as import("./robot-types.ts").HundredRobotContext,
      now,
      rng,
    );
  }

  enterSnapshot(rawTable: RoomState, session: PlayerSession): HundredSnapshot {
    const table = rawTable as unknown as HundredTable;
    return {
      roomType: table.roomType,
      state: table.state,
      roomId: table.roomId,
      inning: table.inning,
      points: session.wallet,
      myBets: table.playerBets.get(session.userId!) || [],
      totalBetsByArea: table.totalBetsByArea,
    };
  }

  siblingRoomPayload(rawTable: RoomState) {
    const table = rawTable as unknown as HundredTable;
    return {
      roomId: table.roomId,
      roomIndex: table.roomIndex,
      roomType: table.roomType,
      totalPeople: table.people,
    };
  }

  ensureSiblingRooms(rawCtx: GameContext) {
    const ctx = rawCtx as unknown as HundredContext;
    return configuredHundredRooms(rawCtx.runtime!, this, ctx.session);
  }

  placeBet(rawCtx: GameContext, request: unknown, responseId = PUSH.BET_RESPONSE) {
    const ctx = rawCtx as unknown as HundredContext;
    // Keep the original guard order and interpret raw fields only at the
    // existing object/amount checks below.
    let body = request as HundredRequest;
    if (ctx.runtime?.env === "prod" && ctx.runtime.userCenterState?.outgoing.size! >= 50000) {
      ctx.send(responseId, {
        roomType: ctx.table.roomType,
        roomId: ctx.table.roomId,
        code: 1,
        points: ctx.session.wallet,
        errorMsg: "战绩保存繁忙，请稍后重试",
      });
      return false;
    }
    if (
      !ctx.smartBet &&
      [...(ctx.table.smartTasks?.values() || [])].some(
        (task) => task.userId === ctx.session.userId && task.status === "running",
      )
    ) {
      ctx.send(responseId, {
        roomType: ctx.table.roomType,
        roomId: ctx.table.roomId,
        code: 1,
        points: ctx.session.wallet,
        errorMsg: "固定任务运行中，请先停止任务",
      });
      return false;
    }
    if (!canAddHundredBettor(ctx.table, ctx.session.userId)) {
      ctx.send(responseId, {
        roomType: ctx.table.roomType,
        roomId: ctx.table.roomId,
        code: 1,
        points: ctx.session.wallet,
        customData: body?.customData ?? 2,
        myBets: ctx.table.playerBets.get(ctx.session.userId) || [],
      });
      return false;
    }
    body = body && typeof body === "object" && !Array.isArray(body) ? body : {};
    const { table, session, send } = ctx;
    const customData = Number(body?.customData ?? 2);
    if (
      table.closing ||
      table.hundredCycleTask ||
      table.hundredBankers?.task ||
      table.state !== this.betState() ||
      !beforeWagerDeadline(table.phaseEndsAt)
    ) {
      send(responseId, {
        customData,
        points: session.wallet,
        roomType: table.roomType,
        code: 1,
        myBets: table.playerBets.get(session.userId) || [],
        roomId: table.roomId,
      });
      return false;
    }
    const params = Array.isArray(body?.params) ? body.params : [];
    const options = this.betOptions(table);
    const normalized = params.map((item: { areaId?: unknown; total?: unknown } | null) => ({
      areaId: Number(item?.areaId),
      total: scoreAmount(item?.total),
    }));
    const cumulative = new Map<number, number>(
      (table.playerBets.get(session.userId) || []).map((bet) => [bet.areaId, bet.total]),
    );
    for (const bet of normalized)
      cumulative.set(bet.areaId, (cumulative.get(bet.areaId) || 0) + bet.total);
    const total = checkedTotal(normalized.map((item) => item.total));
    if (
      !normalized.length ||
      normalized.some(
        (item) =>
          !options.areas.some((area) => area.areaId === item.areaId) ||
          !Number.isSafeInteger(item.total) ||
          item.total < options.minBet ||
          item.total > options.maxBet,
      ) ||
      [...cumulative.values()].some(
        (amount) => !Number.isSafeInteger(amount) || amount > options.maxBet,
      ) ||
      (body.roomId != null && Number(body.roomId) !== Number(table.roomId)) ||
      (body.roomType != null && Number(body.roomType) !== Number(table.roomType)) ||
      !validWager(total, walletOf(ctx).available(session)) ||
      !walletSucceeded(
        debit(
          session,
          total,
          ctx,
          wagerFinance(walletOf(ctx), table, normalized, 1, ctx.smartAttemptId),
        ),
      )
    ) {
      send(responseId, {
        customData,
        points: session.wallet,
        roomType: table.roomType,
        code: 1,
        myBets: table.playerBets.get(session.userId) || [],
        roomId: table.roomId,
      });
      return false;
    }
    const mine = table.playerBets.get(session.userId) || [];
    for (const item of normalized) {
      const areaId = Number(item.areaId);
      const total = Number(item.total || 0);
      const area = ((table.totalBetsByArea || []) as HundredBet[]).find(
        (row) => row.areaId === areaId,
      );
      if (area) {
        area.total += total;
      }
      const exist = mine.find((row) => row.areaId === areaId);
      if (exist) {
        exist.total += total;
      } else {
        mine.push({ areaId, total });
      }
    }
    table.playerBets.set(session.userId, mine);
    table.playerSessions ||= new Map();
    table.playerSessions.set(Number(session.userId), session);
    const broadcast = ctx.io?.broadcast ? ctx.io.broadcast.bind(ctx.io) : send;
    broadcast(PUSH.BET_BROADCAST, {
      roomId: table.roomId,
      roomType: table.roomType,
      allPlayerBets: table.totalBetsByArea,
    });
    send(responseId, {
      customData,
      points: session.wallet,
      roomType: table.roomType,
      code: 0,
      myBets: mine,
      myTotalBets: mine,
      betAreaIds: mine.map((item) => item.areaId),
      roomId: table.roomId,
    });
    return true;
  }

  onMessage(rawCtx: GameContext, msgid: number, payload: unknown): boolean | Promise<boolean> {
    const ctx = rawCtx as unknown as HundredContext;
    if (msgid === SEND.GR_GET_ALL_ROOMS_REQ) {
      ctx.send(
        PUSH.GR_GET_ALL_ROOMS_RES,
        this.ensureSiblingRooms(rawCtx).map((item) => this.siblingRoomPayload(item)),
      );
      return true;
    }
    if (msgid === SEND.ENTER) {
      this.enter(ctx.table, ctx.session);
      ctx.send(PUSH.ENTER_RESPONSE, this.enterSnapshot(ctx.table, ctx.session));
      return true;
    }
    if (msgid === SEND.BET) {
      this.placeBet(rawCtx, payload || {});
      return true;
    }
    return false;
  }

  phasesFor(_table: RoomState) {
    return this.config.timedPhases;
  }

  tick(rawCtx: TableContext) {
    const ctx = rawCtx as unknown as HundredClockContext;
    const table = ctx.table;
    if (table.hundredCycleTask) return table.hundredCycleTask;
    if (table.retired || (table.closing && !table.hand)) return;
    const registry = ctx.runtime?.registry;
    const registered = registry?.getTable?.(table.roomId, table.agentId, table.gameId) === table;
    const preparation = this.beforeTick?.(rawCtx) as Promise<unknown> | undefined;
    if (preparation?.then) {
      const task = Promise.resolve(preparation)
        .then(() => {
          if (table.retired || (table.closing && !table.hand)) return;
          if (
            registered &&
            registry!.getTable!(table.roomId, table.agentId, table.gameId) !== table
          )
            return;
          return this.advanceCycle(rawCtx);
        })
        .finally(() => {
          if (table.hundredCycleTask === task) table.hundredCycleTask = null;
        });
      table.hundredCycleTask = task;
      return task;
    }
    return this.advanceCycle(rawCtx);
  }

  advanceCycle(rawCtx: TableContext) {
    const ctx = rawCtx as unknown as HundredClockContext;
    const table = ctx.table;
    const phases = this.phasesFor(table as unknown as RoomState);
    if (phases?.length) {
      const now = Date.now();
      if (table.hundredPhaseIndex == null) {
        table.hundredPhaseIndex = Math.max(
          0,
          phases.findIndex((p) => p.state === table.state),
        );
        table.phaseEndsAt = now + phases[table.hundredPhaseIndex].seconds * 1000;
        this.pushState(rawCtx);
      } else if (now >= table.phaseEndsAt!) {
        let index = (table.hundredPhaseIndex + 1) % phases.length;
        for (let skipped = 0; phases[index].skip && skipped < phases.length; skipped++)
          index = (index + 1) % phases.length;
        const phase = phases[index];
        table.phaseEndsAt = now + phase.seconds * 1000;
        const done = () => {
          table.hundredPhaseIndex = index;
          table.phaseEndsAt = Date.now() + phase.seconds * 1000;
          this.pushState(rawCtx);
          this.tickRobots(rawCtx);
        };
        const result = this.onCycle(rawCtx, phase.cycle);
        if (result && typeof result.then === "function") {
          const task = result
            .then(done)
            .catch((error: unknown) => {
              table.phaseEndsAt = Date.now();
              throw error;
            })
            .finally(() => {
              if (table.hundredCycleTask === task) table.hundredCycleTask = null;
            });
          table.hundredCycleTask = task;
          return task;
        }
        done();
        return;
      }
      this.tickRobots(rawCtx);
      return;
    }
    table.tick = (table.tick || 0) + 1;
    const cycle = table.tick % (this.config.tickCycle || 8);
    const result = this.onCycle(rawCtx, cycle);
    if (result && typeof result.then === "function") {
      const task = Promise.resolve(result)
        .then(() => {
          this.tickRobots(rawCtx);
          this.pushState(rawCtx);
        })
        .finally(() => {
          if (table.hundredCycleTask === task) table.hundredCycleTask = null;
        });
      table.hundredCycleTask = task;
      return task;
    }
    this.tickRobots(rawCtx);
    this.pushState(rawCtx);
  }

  onCycle(_ctx: TableContext, _cycle: number): void | Promise<unknown> {}

  pushState(rawCtx: TableContext) {
    const ctx = rawCtx as unknown as HundredClockContext;
    ctx.io.broadcast(PUSH.GAME_STATE, {
      state: ctx.table.state,
      inning: ctx.table.inning,
      roomId: ctx.table.roomId,
      roomType: ctx.table.roomType,
    });
  }

  onLeave(rawCtx: GameContext) {
    const ctx = rawCtx as unknown as HundredContext;
    const uid = Number(ctx.session.userId);
    if (!ctx.table.visitors || ctx.table.visitors.delete(uid)) {
      ctx.table.people = Math.max(0, (ctx.table.people || 1) - 1);
    }
    if (!robots.hasPendingHundredBet(ctx.table, uid)) ctx.table.playerSessions?.delete(uid);
    return 0;
  }
}
