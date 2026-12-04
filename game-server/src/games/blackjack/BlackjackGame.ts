import type {
  BlackjackTable,
  BlackjackMember,
  BlackjackGameContext,
  BlackjackTableContext,
  BlackjackEntryRoomInfo,
  BlackjackCreatedTable,
  BlackjackCarryPanel,
  BlackjackPublicSeat,
} from "./types.ts";
import type { GameTask } from "../../core/game-types.ts";
import type { RoomConfig, PlayerSession } from "../../../../shared/types.ts";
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
const casino = await rel<typeof import("./casino.ts")>(import.meta.url, "./casino.ts", v);
const banker = await rel<typeof import("./banker.ts")>(import.meta.url, "./banker.ts", v);
const features = await rel<typeof import("../../core/room-features.ts")>(
  import.meta.url,
  "../../core/room-features.ts",
  v,
);
export class BlackjackGame extends SeatGame<BlackjackTable> {
  declare config: typeof config;
  // Keep the shared factory and describe its initialized concrete result.
  declare createTable: (
    roomId: number,
    roomType: number,
    roomRow: RoomConfig,
  ) => BlackjackCreatedTable;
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
      houseNetScore: 0,
      history: [],
    };
  }
  roomPolicy(table: BlackjackTable) {
    return roomRules(table.cfg);
  }
  params(table: BlackjackTable) {
    return table.hand?.rules || table.roomRules;
  }
  buildConf(table: BlackjackTable) {
    const maxPeople: number = this.maxPeople(table);
    return {
      roomType: "bj21",
      bj21Params: this.params(table),
      playMode: table.playMode,
      gameRoomConfigId: Number(table.cfg!.game_room_config_id),
      maxPeople,
      allowCarryOut: true,
      hundredSwitch: false,
    };
  }
  extraRoomInfo(table: BlackjackTable) {
    return {
      bj21: this.params(table),
      playMode: table.playMode,
      gameState: engine.gameState(table),
      roomStart: true,
      allowCarryOut: true,
      chatHistory: [],
      roomClassification: Number(table.cfg!.room_classification) || 2,
    };
  }
  sit(
    table: BlackjackTable,
    session: PlayerSession,
    host: unknown,
    opts: { pos?: number; buyIn?: number } = {},
  ): BlackjackMember | null | undefined {
    // Shared seating returns either the original table member or its newly
    // initialized seat; the concrete game retains the same object.
    const member = super.sit(table, session, host, opts) as BlackjackMember | null | undefined;
    if (member && casino.isCasino(table)) {
      member.displaySeat = casino.displaySeat(member.pos);
      casino.bindWalletSeat(member, session);
    }
    return member;
  }
  publicMember(member: BlackjackMember): BlackjackPublicSeat {
    const result: BlackjackPublicSeat = super.publicMember(member);
    if (member.displaySeat !== undefined) result.displaySeat = member.displaySeat;
    if (member.casinoWalletSession) result.point = casino.availablePoint(member);
    return result;
  }
  roomInfo(table: BlackjackTable): BlackjackEntryRoomInfo {
    // The shared room projection applies this game's extraRoomInfo first.
    const result = super.roomInfo(table) as BlackjackEntryRoomInfo;
    if (casino.isCasino(table))
      result.memberList = result.memberList.map((m) => ({
        ...m,
        displaySeat: casino.displaySeat(m.pos),
        point: casino.availablePoint(table.members.find((member) => member.uid === m.uid)),
      }));
    return result;
  }
  defaultBuyIn(table: BlackjackTable): number {
    return casino.isCasino(table) ? table.ante * 10 : super.defaultBuyIn(table);
  }
  seated(table: BlackjackTable): BlackjackMember[] {
    return casino.isCasino(table)
      ? table.members.filter(
          (m) => !m.pendingDeparture && !m.carryDeadline && casino.availablePoint(m) >= table.ante,
        )
      : (super.seated(table) as BlackjackMember[]);
  }
  shouldStandAfterRound(table: BlackjackTable, member: BlackjackMember): boolean {
    return casino.isCasino(table)
      ? casino.availablePoint(member) < Math.max(table.ante, table.carryMin)
      : super.shouldStandAfterRound(table, member);
  }
  carryPanel(table: BlackjackTable, session: PlayerSession): BlackjackCarryPanel {
    const panel: BlackjackCarryPanel = super.carryPanel(table, session);
    return casino.isCasino(table)
      ? {
          ...panel,
          carryMin: table.carryMin || table.ante,
          carryDefault: Math.min(
            panel.carryMax,
            Math.max(table.ante, this.params(table).carryDefault),
          ),
        }
      : panel;
  }
  onSitDown(ctx: BlackjackGameContext): void {
    if (casino.isCasino(ctx.table) && !ctx.session.bot) {
      if (banker.isActive(ctx.table, ctx.session.userId)) {
        ctx.send(9999, { msgCode: 95046, errorMsg: "上庄中不能入座" });
        return;
      }
      const selected = ctx.body?.position ?? ctx.body?.pos;
      if (typeof selected !== "number") return;
      const pos = casino.DISPLAY_SEATS.indexOf(selected);
      if (pos < 0) return;
      const existing = ctx.table.members.find((m) => m.uid === ctx.session.userId);
      if (!existing && ctx.session.wallet! < ctx.table.ante) {
        casino.betResponse(
          ctx.io,
          ctx.table,
          ctx.session.userId,
          { targetPos: casino.displaySeat(pos) },
          "CLUB_USER_POINT_NOT_ENOUGH",
          ctx.session.wallet,
        );
        return;
      }
      const member = this.sit(ctx.table, ctx.session, ctx, { pos, buyIn: 0 });
      if (!member) return;
      ctx.io.broadcast(2202, this.publicMember(member));
      ctx.send(9212, casino.availablePoint(member));
      engine.joinBettingHand(ctx.io, ctx.table, member.uid);
      this.queueStart(ctx.table);
      features.pushObservers(ctx);
      return;
    }
    super.onSitDown(ctx);
  }
  onCarryScore(ctx: BlackjackGameContext): void {
    const seated = ctx.table.members.find((m) => m.uid === ctx.session.userId);
    if (casino.isCasino(ctx.table) && seated?.casinoWalletSession) {
      // Stale/manual ordinary buy-ins must not debit a casino account twice.
      ctx.send(3230, {
        uid: seated.uid,
        state: 1,
        carryIn: 0,
        carryBalance: casino.availablePoint(seated),
      });
      return;
    }
    const before = ctx.table.members.find((m) => m.uid === ctx.session.userId)?.point;
    super.onCarryScore(ctx);
    const member = ctx.table.members.find((m) => m.uid === ctx.session.userId);
    if (casino.isCasino(ctx.table) && member && member.point > before!) {
      if (!ctx.session.bot) ctx.io.broadcast(2202, this.publicMember(member));
      engine.joinBettingHand(ctx.io, ctx.table, member.uid);
    }
  }
  holdSeatUntilRoundEnd(table: BlackjackTable, member: Pick<BlackjackMember, "uid">): boolean {
    return table.hand?.players.some((p) => p.uid === member.uid) || false;
  }
  onJoin(ctx: BlackjackGameContext): void {
    banker.bind(ctx.table, ctx.session);
    if (casino.isCasino(ctx.table))
      casino.bindWalletSeat(
        ctx.table.members.find((m) => m.uid === ctx.session.userId),
        ctx.session,
      );
    super.onJoin(ctx);
    ctx.send(2206, this.roomInfo(ctx.table));
    banker.push(ctx, ctx.send);
  }
  onLoginRoom(ctx: BlackjackGameContext): void {
    banker.bind(ctx.table, ctx.session);
    if (casino.isCasino(ctx.table))
      casino.bindWalletSeat(
        ctx.table.members.find((m) => m.uid === ctx.session.userId),
        ctx.session,
      );
    super.onLoginRoom(ctx);
    // JOIN's 9212 can precede asynchronous LiveBlackJack loading. Its onLoad
    // sends LOGIN_ROOM after listeners are installed; restore the balance at
    // that handshake so the native balance handler selects a valid chip.
    if (casino.isCasino(ctx.table)) {
      const member = ctx.table.members.find((m) => m.uid === ctx.session.userId);
      ctx.send(9212, member ? casino.availablePoint(member) : ctx.session.wallet);
      banker.push(ctx, ctx.send);
    }
  }
  afterRound(ctx: BlackjackTableContext): Promise<void> | undefined {
    const funding = casino.flushWalletFunding(ctx);
    const next = (): Promise<void> | undefined => {
      const bank = banker.flush(ctx);
      return bank ? bank.then(() => super.afterRound(ctx)) : super.afterRound(ctx);
    };
    return funding ? funding.then(next) : next();
  }
  onLeave(ctx: BlackjackGameContext): number {
    banker.leave(ctx);
    return super.onLeave(ctx);
  }
  onPlayingSnapshot(ctx: BlackjackGameContext): void {
    engine.pushSnapshot(ctx.send, ctx.table, ctx.session);
  }
  onMessage(
    ctx: BlackjackGameContext,
    id: number,
    body: Record<string, unknown> = {},
  ): boolean | Promise<boolean> {
    if (banker.request(ctx, id, body)) return true;
    if (super.onMessage(ctx, id, body)) return true;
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
      ctx.send(PUSH.HISTORY, engine.historyPayload(ctx.table, body, ctx.session.userId));
      return true;
    }
    if (Object.values(SEND).includes(id)) {
      const ok = engine.act(ctx.io, ctx.table, ctx.session.userId, id, body);
      if (!ok && id === SEND.BET && casino.isCasino(ctx.table))
        casino.betResponse(
          ctx.io,
          ctx.table,
          ctx.session.userId,
          body,
          engine.casinoBetError(ctx.table, ctx.session.userId, body) || "BET_FAILED",
          ctx.session.wallet,
        );
      else if (!ok) ctx.send(PUSH.TIP, { code: 1 });
      return true;
    }
    return false;
  }
  startRound(ctx: BlackjackTableContext): boolean | void {
    // Shared tick can reach startRound after scheduling on this same tick.
    // Complete the casino boundary before engine.begin freezes liability.
    if (!banker.ready(ctx.table)) return;
    return engine.begin(ctx.io, ctx.table);
  }
  playTick(ctx: BlackjackTableContext, now: number): GameTask {
    const hand = ctx.table.hand;
    const ticking = engine.tick(ctx.io, ctx.table, now);
    // END has consumed the round interval. Reuse common payout, admission and
    // lifecycle guards now instead of adding another one-second server tick.
    const finished = (): GameTask => {
      if (hand && !ctx.table.hand) {
        const pending = this.afterRound(ctx);
        // Return the original admission task so the common tick and its wallet
        // transaction cannot finish before cleanup or swallow its rejection.
        if (pending) return pending;
        return super.tick(ctx);
      }
    };
    if (ticking && typeof ticking.then === "function")
      return Promise.resolve(ticking).then(finished);
    return finished();
  }
}
export default new BlackjackGame();
