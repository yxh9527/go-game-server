import { randomBytes, randomInt } from "node:crypto";
import type { ServiceLogger } from "../../../shared/logger";
import { SlotRpcError, type SlotBet, type SlotUser, type SlotsRpc } from "../rpc/types";
import { SpinError, type RandomInt } from "../core/baseLogic";
import {
  generateRound,
  type Plan,
  type RoundGame,
  type SpinInput,
  type SpinState,
} from "../core/round";
import type { RoundStore } from "../core/store";

export interface RoundRuntime {
  rpc: SlotsRpc;
  store: RoundStore;
  log: ServiceLogger;
  paidEnabled: boolean;
  now?: () => number;
  random?: RandomInt;
}

type Save = (value: string | null, dueAt?: number) => Promise<void>;
type Closed<S> = { previousId: string; last: S };
interface Active<S> extends Plan<S> {
  owner: SlotUser;
  previousId: string;
  cursor: number;
  expires: number;
  pending?: SlotBet;
  rollback?: Closed<S>;
}
type Snapshot<S> = Active<S> | Closed<S>;

/** 64 位无符号十进制编号，不依赖单机进程计数或时钟。 */
function spinId() {
  return randomBytes(8).readBigUInt64BE().toString();
}

/** protobuf 的 bytes 字段不能按普通对象恢复。 */
function encode(value: unknown) {
  return JSON.stringify(value, (_, v) =>
    v instanceof Uint8Array ? { $bytes: Buffer.from(v).toString("base64") } : v,
  );
}

/** 恢复服务端自己写入的盘面，不接受客户端状态。 */
function decode<S>(raw: string | null): Snapshot<S> | undefined {
  return raw
    ? JSON.parse(raw, (_, v) =>
        typeof v?.$bytes === "string" ? Uint8Array.from(Buffer.from(v.$bytes, "base64")) : v,
      )
    : undefined;
}

/** 锁和局存储只按可信身份分区，同一玩家换会话、换进程不换局。 */
function playerKey({ userId, agentId, currencyType, gameId }: SlotUser) {
  return JSON.stringify([agentId, userId, currencyType, gameId]);
}

/** 带额外投注选项的玩法在持锁重发时补充校验。 */
interface SessionGame<R extends SpinInput, S extends SpinState> extends RoundGame<R, S> {
  matchesOptions?(request: R, last: S): boolean;
}

/** 在同一把玩家锁内执行请求和超时回收，资金 RPC 前持久化完整意图。 */
export class Rounds<R extends SpinInput, S extends SpinState> {
  private readonly runtime: RoundRuntime;
  private readonly game: SessionGame<R, S>;
  private readonly gameId?: number;
  private readonly now: () => number;

  /** 依赖由常驻进程传入，玩法由本次受理的发布版本提供。 */
  constructor(runtime: RoundRuntime, game: SessionGame<R, S>, gameId?: number) {
    this.runtime = runtime;
    this.game = game;
    this.gameId = gameId;
    this.now = runtime.now ?? Date.now;
  }

  /** 幂等重发只重读最后一把，档位改变或前驱失效均拒绝。 */
  async play(
    user: SlotUser,
    request?: R,
    options?: { settleActive?: boolean },
  ): Promise<S> {
    return this.runtime.store.locked(playerKey(user), async (raw, save) => {
      const before = decode<S>(raw);
      let snapshot = await this.recover(before, save);
      // GameInfo 重连不能把连消/免费局中间态当初始盘面下发；先结清整局再返回终态。
      if (!request && options?.settleActive && snapshot && "spins" in snapshot) {
        snapshot = await this.settleActive(snapshot, save);
      }
      const active = snapshot && "spins" in snapshot ? snapshot : undefined;
      const last =
        snapshot && ("last" in snapshot ? snapshot.last : snapshot.spins[snapshot.cursor].state);
      if (!request) {
        const cents = before && "spins" in before && last ? Math.round(last.bl * 100) : user.cents;
        return this.game.gameInfo(cents, last, user.currencyType);
      }
      if (last && request.id === snapshot?.previousId) {
        if (last.cs !== request.cs || last.ml !== request.ml || this.game.matchesOptions?.(request, last) === false)
          throw new SpinError("STALE_SPIN");
        return last;
      }
      if (active) return this.doSpinFree(active, request, save);
      if (!this.runtime.paidEnabled) throw new SlotRpcError("WALLET_UNAVAILABLE");
      return this.doSpin(
        user,
        request,
        snapshot && "last" in snapshot ? snapshot : undefined,
        save,
      );
    });
  }

  /** 正常下注只在原局结清后进入；明确的无扣款奖池拒绝才允许换候选局。 */
  private async doSpin(user: SlotUser, request: R, previous: Closed<S> | undefined, save: Save) {
    const prior = previous?.last ?? this.game.gameInfo(user.cents, undefined, user.currencyType);
    const retrySpin = () => {
      const now = this.now();
      const round: Active<S> = {
        ...generateRound(
          this.game,
          request,
          prior,
          user.cents,
          now,
          spinId,
          this.runtime.random ?? randomInt,
        ),
        owner: user,
        previousId: request.id,
        cursor: 0,
        expires: now + 300_000,
        rollback: previous,
      };
      round.pending = this.bet(round, "paid");
      return round;
    };
    return this.retryDoBet(retrySpin, save);
  }

  /** 首次下注不计入 50 次重试；仅奖池明确拒付才继续，玩家余额不足直接报错。 */
  private async retryDoBet(retrySpin: () => Active<S>, save: Save) {
    for (let retries = 0; retries <= 50; retries++) {
      const round = retrySpin();
      if (await this.commit(round, save, false)) return round.spins[0].state;
      this.runtime.log.warn("slots pool rejected", { roundId: round.spins[0].state.sid, retries });
    }
    throw new SlotRpcError("POOL_INSUFFICIENT");
  }

  /** 后续请求只消费已存盘面，不再开奖、扣款或重新检查奖池。 */
  private async doSpinFree(round: Active<S>, request: R, save: Save) {
    const last = round.spins[round.cursor].state;
    if (request.id !== last.sid) throw new SpinError("STALE_SPIN");
    if (request.cs !== last.cs || request.ml !== last.ml) throw new SpinError("FREE_STAKE_LOCKED");
    round.previousId = last.sid;
    const next = round.spins[++round.cursor];
    next.bt = this.now();
    if (round.cursor === round.spins.length - 1) {
      round.pending = this.bet(round, "settle");
      await this.commit(round, save, false);
    } else await this.persist(round, save);
    return next.state;
  }

  /** 服务端构造资金原文；未结束时只上报首把，结束时包含全部逐把历史。 */
  private bet(round: Active<S>, phase: SlotBet["phase"]): SlotBet {
    const { userId, agentId, account, currencyType, gameId } = round.owner;
    const { spins, debit, reserve } = round;
    const first = spins[0];
    const paid = phase === "paid";
    const complete = !paid || spins.length === 1;
    const visible = complete ? spins : [first];
    const total = visible.reduce((sum, turn) => sum + turn.payout, 0);
    const payout = paid ? first.payout : total - first.payout;
    if (!Number.isSafeInteger(total) || (!paid && payout > reserve))
      throw new Error("INVALID_SLOT_TOTAL");
    return {
      userId,
      agentId,
      account,
      currencyType,
      gameId,
      roundId: first.state.sid,
      phase,
      debit,
      complete,
      payout,
      reserve: paid ? reserve : 0,
      refund: paid ? 0 : reserve - payout,
      record: {
        tid: first.state.sid,
        gid: gameId,
        cc: currencyType,
        gtba: debit / 100,
        gtwa: total / 100,
        gtwla: (total - debit) / 100,
        bt: first.bt,
        ge: this.game.events(first.state, visible.length),
        mgcc: 0,
        fscc: 0,
        bd: visible.map(({ state, bt }) => this.game.genRecord(state, bt)),
      },
    };
  }

  /** 资金意图优先调度确认；正常局使用固定超时时间，绝不靠键过期清除责任。 */
  private persist(round: Active<S>, save: Save) {
    return save(encode(round), round.pending ? this.now() + 5_000 : round.expires);
  }

  /** 未决交易先查凭证。仅权威端明确查无原交易才重送同一幂等键、同一原文。 */
  private async commit(
    round: Active<S>,
    save: Save,
    recovering: boolean,
  ): Promise<Snapshot<S> | false> {
    const bet = round.pending!;
    const { rpc, log } = this.runtime;
    await this.persist(round, save);
    const rollback = () => save(round.rollback ? encode(round.rollback) : null);
    let result;
    try {
      const known = recovering ? await rpc.confirmSlotbet(bet) : undefined;
      result = known ?? (await rpc.doSlotbet(bet));
    } catch (error) {
      if (
        bet.phase === "paid" &&
        error instanceof SlotRpcError &&
        error.message === "INSUFFICIENT_BALANCE"
      )
        await rollback();
      throw error;
    }
    if (result === false) {
      if (bet.phase !== "paid") throw new Error("RESERVED_PAYOUT_REJECTED");
      await rollback();
      return false;
    }
    log.info("slots confirmed", {
      roundId: bet.roundId,
      phase: bet.phase,
      payout: bet.payout,
      recovering,
    });
    delete round.pending;
    delete round.rollback;
    const last = round.spins[round.cursor].state;
    const delta = result.cents - Math.round(last.bl * 100);
    if (delta) {
      const adjust = ({ state }: { state: S }) => {
        state.blb = (Math.round(state.blb * 100) + delta) / 100;
        state.blab = (Math.round(state.blab * 100) + delta) / 100;
        state.bl = (Math.round(state.bl * 100) + delta) / 100;
      };
      for (let i = round.cursor; i < round.spins.length; i++) adjust(round.spins[i]);
    }
    if (!bet.complete) {
      await this.persist(round, save);
      return round;
    }
    const closed = { previousId: round.previousId, last };
    await save(encode(closed));
    return closed;
  }

  /** 请求与定时器共用恢复路径；退出后无需登录令牌也能用原身份结清。 */
  private async recover(
    snapshot: Snapshot<S> | undefined,
    save: Save,
  ): Promise<Snapshot<S> | undefined> {
    if (!snapshot || !("spins" in snapshot)) return snapshot;
    if (snapshot.pending) {
      const result = await this.commit(snapshot, save, true);
      if (!result) throw new SlotRpcError("POOL_INSUFFICIENT");
      if ("last" in result) return result;
    }
    const now = this.now();
    if (now >= snapshot.expires) return this.settleActive(snapshot, save);
    return snapshot;
  }

  /** 把已预生成的剩余把一次性走完并按 settle 阶段结清，供到期与 GameInfo 重连共用。 */
  private async settleActive(round: Active<S>, save: Save): Promise<Closed<S>> {
    const now = this.now();
    round.previousId = round.spins[round.cursor].state.sid;
    while (round.cursor < round.spins.length - 1) round.spins[++round.cursor].bt = now;
    round.pending = this.bet(round, "settle");
    const closed = await this.commit(round, save, false);
    if (!closed) throw new Error("RESERVED_PAYOUT_REJECTED");
    if (!("last" in closed)) throw new Error("INVALID_SLOT_SETTLEMENT");
    return closed;
  }

  /** 只扫本游戏到期的玩家键；抢锁后重读最新游标，单个资金故障不阻塞其他玩家。 */
  async sweep() {
    const { store, log } = this.runtime;
    const keys = (await store.due(this.now(), 64)).filter((key) => {
      if (this.gameId === undefined) return true;
      try {
        const id = JSON.parse(key);
        return Array.isArray(id) && id[3] === this.gameId;
      } catch {
        return false;
      }
    });
    await Promise.all(
      keys.map(async (key) => {
        try {
          await store.locked(key, (raw, save) => this.recover(decode<S>(raw), save));
        } catch (error) {
          log.error("slots recovery failed", key, error);
        }
      }),
    );
  }
}
