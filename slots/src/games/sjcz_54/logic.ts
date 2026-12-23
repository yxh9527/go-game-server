import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse, type CaptainsBountyBetRequest } from "../../proto/54";
import { config } from "./config";
import { evaluate, hashResult, nextStage, removedPositions, winType } from "./utils";

// 整局预生成期间普通连消共享的历史索引。服务只把首把和可见把数传给 events；
// 索引随候选快照保存，不是 Spin 协议或逐把历史的一部分。
type Spin = SlotCommonResponse & { cascadeEvents?: { freeAt?: number } };

export class Logic extends BaseLogic<CaptainsBountyBetRequest, Spin> {
  /** 入场采用无奖初盘；重连保留已展示的状态，钱包由服务层按分传入。 */
  gameInfo(balance: number, previous?: Spin, currency = "PGC"): SlotCommonResponse {
    const bl = balance / 100;
    const current = previous ?? SlotCommonResponse.create({
      sid: "0", psid: "0", st: config.base, nst: config.base, wt: "C", wk: "0_C",
      cs: 0.3, ml: 2, wm: 1, rl: [...config.initial], bl,
    });
    return {
      ...current,
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {},
        cs: config.coinCents.map((c) => c / 100),
        ml: [...config.levels], mxl: config.lines.length, wt: config.thresholds,
      },
    };
  }

  /** 最后一次免费旋转仍可能触发连消，只有回到付费态才结清。 */
  complete(state: Spin) {
    return state.nst === config.base;
  }

  /** 直接触发免费只有事件 2；普通连消后触发才同时包含事件 1、2。 */
  events(first: Spin, count: number) {
    const freeAt = first.cascadeEvents?.freeAt;
    return freeAt !== undefined && count >= freeAt ? [1, 2, 11] : first.ge;
  }

  /** 只对主旋转扣费（分），所有后续消除和免费把锁定原档位。 */
  protected stake({ cs, ml }: CaptainsBountyBetRequest, previous: Spin) {
    if (!config.coinCents.some((c) => cs === c / 100) || !config.levels.some((n) => ml === n)) {
      throw new SpinError("INVALID_STAKE");
    }
    if (previous.nst === config.base) return Math.round(cs * 100) * ml * config.lines.length;
    if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
    return 0;
  }

  /** 每轴只生成顶部所需的新符号；一次停轴的新增格最多一个夺宝。 */
  protected genSymbol(st: number, col: number, count: number, random: RandomInt): number[] {
    const { base, cascade, free, freeCascade } = config.weights;
    const reels = st === config.base ? base : st === config.cascade ? cascade :
      st === config.free ? free : freeCascade;
    const weights = reels[col];
    const sc = weights[config.scatter];
    const scatterRow = Math.floor(random(config.weightTotal) / sc);
    const symbols: number[] = [];
    for (let row = 0; row < count; row++) {
      if (row === scatterRow) {
        symbols.push(config.scatter);
        continue;
      }
      let draw = random(config.weightTotal - sc);
      for (let id = 0; id < weights.length; id++) {
        if (id !== config.scatter && (draw -= weights[id]) < 0) {
          symbols.push(id);
          break;
        }
      }
    }
    return symbols;
  }

  /** 保留未消除格的相对顺序，补入符号按从上到下的顺序同时写入 rl 和 rns。 */
  protected board(st: number, random: RandomInt, previous?: Spin) {
    const state = SlotCommonResponse.create();
    const removed = previous ? removedPositions(previous.wp) : 0;
    for (let col = 0; col < 5; col++) {
      const start = 3 * col;
      let count = 3;
      if (previous) {
        for (let pos = start + 2; pos >= start; pos--) {
          if (!(removed & (1 << pos))) state.rl[start + --count] = previous.rl[pos];
        }
      }
      const symbols = count ? this.genSymbol(st, col, count, random) : [];
      for (let row = 0; row < count; row++) state.rl[start + row] = symbols[row];
      if (previous) state.rns.push({ Value: symbols });
    }
    return state;
  }

  /** 对完整盘面计算本把增量；连赢深度只作用于当前连消，不跨免费旋转。金额均以分计算。 */
  protected settleBoard(
    state: Spin, request: CaptainsBountyBetRequest, st: number, depth: number,
    turn: number, sid: string, psid: string, balanceAfterDebit: number,
  ) {
    const { cs, ml, pf, wk } = request;
    const free = st === config.free || st === config.freeCascade;
    const factors = free ? config.freeMultipliers : config.multipliers;
    state.wm = factors[Math.min(depth, factors.length - 1)];
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.lines.length;
    const debit = st === config.base ? bet : 0;
    const baseWin = evaluate(state, unit);
    const payout = baseWin * state.wm;
    // 夺宝不会被炸掉，必须等连消结束，连同补入的夺宝一起算一次。
    let scatter = 0;
    if (!payout) for (const id of state.rl) if (id === config.scatter) scatter++;
    const awarded = scatter >= config.trigger
      ? config.freeSpins + (scatter - config.trigger) * config.extraSpins : 0;
    const tw = payout / 100;
    Object.assign(state, {
      sid, psid, st, pf, wk, wt: "C", cs, ml,
      blb: (balanceAfterDebit + debit) / 100,
      blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100,
      tb: debit / 100, tbb: bet / 100, tw, ctw: tw, np: (payout - debit) / 100,
      ge: [free || awarded ? 2 : 1, 11],
      cwc: payout ? depth + 1 : 0,
      pcwc: payout && st === config.base ? 1 : 0,
      gwt: winType(payout, bet),
      hashr: hashResult(turn, state, bet, payout),
    } satisfies Partial<SlotCommonResponse>);
    if (payout || depth) state.rs = { bw: st === config.base ? 0 : baseWin / 100, aw: tw };
    const spinDelta = awarded - (st === config.free ? 1 : 0);
    return { payout, awarded, free, spinDelta };
  }

  /** 推进普通、普通消除、免费、免费消除四个阶段，维护分段与整局累计奖金。 */
  protected resolve(
    request: CaptainsBountyBetRequest, previous: Spin, sid: string,
    balanceAfterDebit: number, random: RandomInt,
  ) {
    const st = previous.nst;
    const paid = st === config.base;
    const cascade = st === config.cascade || st === config.freeCascade;
    const state: Spin = this.board(st, random, cascade ? previous : undefined);
    if (!paid) state.fstc = { ...previous.fstc, [st]: (previous.fstc[st] ?? 0) + 1 };
    const turn = Object.values(state.fstc).reduce((sum, n) => sum + n, 0);
    const { payout, awarded, free, spinDelta } = this.settleBoard(
      state, request, st, cascade ? previous.cwc : 0, turn, sid,
      paid ? sid : previous.psid, balanceAfterDebit,
    );
    state.aw = ((paid ? 0 : Math.round(previous.aw * 100)) + payout) / 100;
    if (cascade) state.rs!.aw = (Math.round(previous.rs!.aw * 100) + payout) / 100;
    if (free) {
      const fs = previous.fs!;
      state.fs = {
        s: fs.s + spinDelta,
        ts: fs.ts + awarded,
        as: { Value: awarded },
        aw: (Math.round(fs.aw * 100) + payout) / 100,
      };
    } else if (awarded) {
      state.fs = { s: awarded, ts: awarded, as: { Value: 0 }, aw: 0 };
    }
    state.nst = nextStage(free, payout > 0, !!state.fs?.s);
    if (paid && payout) state.cascadeEvents = {};
    if (st === config.cascade && previous.cascadeEvents) {
      if (awarded) previous.cascadeEvents.freeAt = turn + 1;
      else if (payout) state.cascadeEvents = previous.cascadeEvents;
    }
    return { state, payout };
  }

  /** 只投影已结算的逐把结果；历史的空集合、nullable 和赔率 JSON 与 protobuf 表示不同。 */
  genRecord(state: Spin, bt: number) {
    const { cascadeEvents, ci, fs, wp, rns, rs, fstc, rwsp, ...detail } = state;
    const gd = {
      ...detail,
      wp: state.tw ? Object.fromEntries(Object.entries(wp).map(([k, v]) => [k, v.Value])) : null,
      lw: state.tw ? state.lw : null,
      lwm: state.tw ? state.lwm : null,
      rwsp: rwsp ? JSON.parse(rwsp) as Record<string, number> : null,
      rns: state.st === config.base ? null : rns.map((v) => v.Value),
      rs: rs ?? null,
      fs: fs ? { ...fs, as: fs.as?.Value ?? null } : null,
      fstc: state.st === config.base ? null : fstc,
      imw: false, pmt: null, ab: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
    };
    return { tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt, gd };
  }
}
