import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import type { RoundGame } from "../../core/round";
import { SlotCommonResponse as Spin, type WildApe3258BetRequest as Request } from "../../proto/1508783";
import { config, type Stage } from "./config";
import { assemble, evaluate, hashResult, historyDetail, roll } from "./utils";

// 预生成期间同局共享首次免费触发序号。结算服务只把首把和可见把数交给 events。
export type State = Spin & { history?: { freeAt: number } };

export class Logic extends BaseLogic<Request, State> implements RoundGame<Request, State> {
  /** 首次入场显示静态盘面；重连沿用已展示的结果，钱包余额由服务层按分传入。 */
  gameInfo(balance: number, previous?: State, currency = "PGC"): State {
    const bl = balance / 100;
    let current = previous;
    if (!current) {
      const es: Spin["es"] = {};
      const eb: Spin["eb"] = {};
      config.initial.blocks.forEach(([fp, lp, bt], index) => {
        const key = index + 1;
        const cells: number[] = [];
        for (let p = fp; p <= lp; p++) cells.push(p);
        es[key] = { Value: cells };
        eb[key] = { fp, lp, bt, ls: 1 };
      });
      const copyEs = (): Spin["es"] => {
        const result: Spin["es"] = {};
        for (const key in es) result[+key] = { Value: [...es[key].Value] };
        return result;
      };
      const copyEb = (): Spin["eb"] => {
        const result: Spin["eb"] = {};
        for (const key in eb) result[+key] = { ...eb[key] };
        return result;
      };
      current = Spin.create({
        sid: "0", psid: "0", st: config.base, nst: config.base, cs: 0.3, ml: 2,
        gm: config.initial.gm, gwt: -1, wk: "0_C", wt: "C", bl,
        rl: [...config.initial.rl], orl: [...config.initial.orl],
        now: config.initial.now, nowpr: [...config.initial.nowpr], sc: config.initial.sc,
        es: copyEs(), esb: copyEs(), eb: copyEb(), ebb: copyEb(),
      });
    }
    return {
      ...current,
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {},
        cs: config.coinCents.map((v) => v / 100), ml: [...config.levels], mxl: config.lines,
        maxwm: { Value: config.maxWinMultiplier }, wt: config.thresholds,
      },
    };
  }

  /** 最后一次免费旋转仍可能连消，只以回到付费态为结束条件。 */
  complete(state: State) {
    return state.nst === config.base;
  }

  /** 主局中途触发免费时，完整历史需同时展示两类事件。 */
  events(first: State, count: number) {
    const at = first.history?.freeAt;
    return at && at <= count ? [1, 2, 11] : first.ge;
  }

  /** 只接受常规投注。主旋转扣整数分，所有续转均锁定原档位。 */
  protected stake({ cs, ml, fb }: Request, previous: State) {
    const coin = config.coinCents.find((c) => cs === c / 100);
    if (!coin || !config.levels.some((level) => level === ml) || fb !== 0) throw new SpinError("INVALID_STAKE");
    if (previous.nst === config.base) return coin * ml * config.lines;
    if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
    return 0;
  }

  /** 仅抽取本列新图案、尺寸和金框，历史回放只替换这个来源。 */
  protected genSymbol(st: Stage, column: number, count: number, random: RandomInt) {
    return roll(st, column, count, random);
  }

  /** 连消由前一把的剩余盘面补落，付费和免费首轮整盘生成。 */
  protected board(st: Stage, active: boolean, random: RandomInt, prior?: State) {
    const drop = st === config.cascade || st === config.freeCascade;
    return assemble(active, (column, count) => this.genSymbol(st, column, count, random), drop ? prior : undefined);
  }

  /** 从盘面独立计算倍乘前奖金（分）与加转次数。连消结束才兑现夺宝，避免重复触发。 */
  protected outcome(request: Request, state: Spin, st: Stage, sid: string, psid: string) {
    const { cs, ml, wk, pf } = request;
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.lines;
    const debit = st === config.base ? bet : 0;
    const raw = evaluate(state, unit);
    const added = !raw && state.sc >= config.trigger
      ? config.freeSpins + (state.sc - config.trigger) * config.extraSpins : 0;
    Object.assign(state, {
      sid, psid, st, cs, ml, pf, wk, wt: "C", tb: debit / 100, tbb: bet / 100,
      mwbs: state.orl[config.ape[0]] === config.wild, pcwc: debit && raw ? 1 : 0,
    } satisfies Partial<Spin>);
    return { raw, added, bet, debit };
  }

  /** 按整局剩余额度截断本把派彩，写入实际赢分等级和展示金额。金额入参和返回值都是分。 */
  protected award(state: Spin, raw: number, bet: number, debit: number, priorWin: number, balance: number) {
    const limit = bet * config.maxWinMultiplier - priorWin;
    const payout = Math.min(raw * state.gm, limit);
    state.imw = payout === limit;
    state.gwt = this.winTier(payout, bet);
    state.tw = state.ctw = payout / 100;
    state.np = (payout - debit) / 100;
    state.aw = (priorWin + payout) / 100;
    state.blb = (balance + debit) / 100;
    state.blab = balance / 100;
    state.bl = (balance + payout) / 100;
    return payout;
  }

  /** 以单把实际派彩和原始投注（分）计算赢奖等级。 */
  protected winTier(payout: number, bet: number) {
    const { mw, bw, mgw, smgw } = config.thresholds;
    return payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3 : payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
  }

  /** 连消扣完前不切换免费次数，封顶优先于连消和加转。 */
  protected advance(state: Spin, free: boolean, remaining: number) {
    state.nst = state.imw ? config.base
      : state.twbm ? (free ? config.freeCascade : config.cascade)
      : remaining ? config.free : config.base;
    state.ge = [state.nst === config.free ? 2 : 1, 11];
  }

  /** 按已完成的连消次数计算当前倍率；免费阶段累计所有免费连消，不随新一转清零。 */
  protected multiplier(free: boolean, drops: number) {
    if (free) return (drops + 1) * config.step;
    return drops >= config.locks ? (drops - config.locks + 1) * config.step : 1;
  }

  /** 主局两次连赢后解锁，免费阶段从两倍开始且跨次保留倍率；同一付费局共用 psid。 */
  protected resolve(request: Request, previous: State, sid: string, balanceAfterDebit: number, random: RandomInt) {
    const st = previous.nst as Stage;
    const paid = st === config.base;
    const free = st === config.free || st === config.freeCascade;
    const drop = st === config.cascade || st === config.freeCascade;
    const rsc = st === config.cascade ? previous.rsc + 1 : 0;
    const active = free || rsc >= config.locks;
    const state: State = this.board(st, active, random, previous);
    const { raw, added, bet, debit } = this.outcome(request, state, st, sid, paid ? sid : previous.psid);
    state.rsc = rsc;
    if (!paid) state.fstc = { ...previous.fstc, [st]: (previous.fstc[st] ?? 0) + 1 };
    state.gm = this.multiplier(free, free ? state.fstc[config.freeCascade] ?? 0 : rsc);
    const priorWin = paid ? 0 : Math.round(previous.aw * 100);
    const payout = this.award(state, raw, bet, debit, priorWin, balanceAfterDebit);
    state.ssaw = ((drop ? Math.round(previous.ssaw * 100) : 0) + payout) / 100;
    state.cwc = payout ? (drop ? previous.cwc : 0) + 1 : 0;
    const turn = (state.fstc[config.cascade] ?? 0) + (state.fstc[config.free] ?? 0) + (state.fstc[config.freeCascade] ?? 0);
    state.history = paid ? { freeAt: 0 } : previous.history;
    if (free) {
      const fs = previous.fs!;
      state.fs = {
        s: fs.s - Number(st === config.free) + added, ts: fs.ts + added, as: added,
        aw: (Math.round(fs.aw * 100) + payout) / 100,
      };
    } else if (added) {
      state.fs = { s: added, ts: added, as: 0, aw: 0 };
      if (state.history) state.history.freeAt = turn + 1;
    }
    this.advance(state, free, state.fs?.s ?? 0);
    state.hashr = hashResult(state, turn, bet, payout);
    return { state, payout };
  }

  /** 将已派彩响应投影为逐把历史，不暴露整局事件摘要，不重复计算资金。 */
  genRecord(state: State, bt: number) {
    const { history: _history, ...spin } = state;
    return { tid: spin.sid, bt, bl: spin.bl, tba: spin.tb, twla: spin.np, gd: historyDetail(spin) };
  }
}
