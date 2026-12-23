import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse, type CocktailNiteBetRequest } from "../../proto/117";
import { config } from "./config";
import { evaluate, fill, hashResult, historyDetail, rollReel } from "./utils";

// 整局预生成时各把共享事件标志。服务只把首把传给 events，JSON 快照需能保留此标志。
type State = SlotCommonResponse & { roundEvents?: { free: boolean } };

/** 由 config 初盘面构造入场响应，复制数组和映射以隔离配置常量。 */
function initialState(bl: number): SlotCommonResponse {
  const { initial } = config;
  const state = SlotCommonResponse.create({
    sid: "0", psid: "0", st: config.base, nst: config.base, bl, blb: bl, blab: bl,
    wt: "C", wk: "0_C", cs: 0.3, ml: 2, gwt: -1, ge: [1, 11],
    rl: [...initial.rl], orl: [...initial.orl], now: initial.now, nowpr: [...initial.nowpr],
    gm: initial.gm, morl: [...config.initialMultipliers], mrl: [...config.initialMultipliers],
  });
  for (const [key, value] of Object.entries(initial.esb)) state.esb[+key] = { Value: [...value] };
  for (const [key, block] of Object.entries(initial.ebb)) state.ebb[+key] = { ...block };
  for (const [key, value] of Object.entries(initial.es)) state.es[+key] = { Value: [...value] };
  for (const [key, block] of Object.entries(initial.eb)) state.eb[+key] = { ...block };
  return state;
}

export class Logic extends BaseLogic<CocktailNiteBetRequest, State> {
  /** 入场显示无奖初盘，重连保留已展示的状态，钱包以服务传入的分为准。 */
  gameInfo(cents: number, previous?: SlotCommonResponse, currency = "PGC"): SlotCommonResponse {
    const bl = cents / 100;
    const state = previous ? { ...previous } : initialState(bl);
    state.ci = {
      bl, cc: currency, inwe: false, iuwe: false, gcs: {},
      cs: config.coinCents.map(c => c / 100), ml: [...config.levels],
      mxl: config.lines, wt: config.thresholds,
    };
    return state;
  }

  /** 末次免费旋转中奖后仍需完成连消，以回到付费状态作为结清条件。 */
  complete(state: SlotCommonResponse) {
    return state.nst === config.base;
  }

  /** 免费可能在连消末尾才触发，预占时只展示首把已发生的事件。 */
  events(first: State, count: number) {
    return first.fs || (count > 1 && first.roundEvents?.free) ? [1, 2, 11] : [1, 11];
  }

  /** 校验面额和倍数。免费与连消都锁定原注，只在主旋转收取二十份单注（分）。 */
  protected stake({ cs, ml, fb }: CocktailNiteBetRequest, previous: SlotCommonResponse) {
    if (fb !== 0 || !config.coinCents.some(c => c / 100 === cs) || !config.levels.some(n => n === ml)) {
      throw new SpinError("INVALID_STAKE");
    }
    if (!this.complete(previous)) {
      if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
      return 0;
    }
    return Math.round(cs * 100) * ml * config.lines;
  }

  /** 仅抽取该轴的空缺位置。高度为负时新抽大块，为零时只补单格。 */
  protected genSymbol(st: number, col: number, count: number, height: number, random: RandomInt) {
    return rollReel(st, col, count, height, random);
  }

  /** 先生成整盘，再按合并后的独立符号判奖。连消使用上把变身后的留存盘面。 */
  protected outcome(request: CocktailNiteBetRequest, st: number, prior: SlotCommonResponse | undefined, random: RandomInt) {
    const { cs, ml, wk, pf } = request;
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.lines;
    const state: State = SlotCommonResponse.create({ st, cs, ml, wk, pf, wt: "C", tbb: bet / 100 });
    fill(state, prior, (col, count, height) => this.genSymbol(st, col, count, height, random));
    const total = evaluate(state, unit, prior);
    state.cwc = total ? (prior?.cwc ?? 0) + 1 : 0;
    state.pcwc = st === config.base && total ? 1 : 0;
    const award = !total && state.sc >= config.trigger
      ? config.freeSpins + (state.sc - config.trigger) * config.extraSpins : 0;
    return { state, bet, total, award };
  }

  /** 只在上一把用过百搭时移除对应倍数，按右端最大值逐个递增补入。 */
  private advanceMultipliers(state: SlotCommonResponse, previous: SlotCommonResponse) {
    const reset = state.st === config.base || (state.st === config.free && previous.st < config.free);
    state.morl = reset ? [...config.initialMultipliers] : previous.mrl;
    if (state.rs && previous.mwp.length) {
      state.mrl = state.morl.filter((_, i) => !previous.mwp.includes(i));
      let value = state.morl[3];
      for (let i = 0; i < previous.mwp.length; i++) {
        value += config.multiplierStep;
        state.rs.rnm.push(value);
        state.mrl.push(value);
      }
    } else state.mrl = state.morl;
    state.gm = state.mwp.length ? state.mwp.reduce((sum, i) => sum + state.mrl[i], 0) : state.twbm ? 1 : 0;
  }

  /** 按本把派彩与原注（分）计算展示等级。 */
  protected winTier(payout: number, bet: number) {
    const { mw, bw, mgw, smgw } = config.thresholds;
    return payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3 : payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
  }

  /** 以分结算本把，分别累计单次旋转、免费阶段和整局奖金。无奖停盘才结算夺宝。 */
  protected resolve(request: CocktailNiteBetRequest, previous: State, sid: string,
    balanceAfterDebit: number, random: RandomInt) {
    const st = previous.nst;
    const paid = st === config.base;
    const free = st === config.free || st === config.freeCascade;
    const prior = st === config.cascade || st === config.freeCascade ? previous : undefined;
    const { state, bet, total, award } = this.outcome(request, st, prior, random);
    this.advanceMultipliers(state, previous);
    const payout = total * state.gm;
    const debit = paid ? bet : 0;
    state.sid = sid;
    state.psid = paid ? sid : previous.psid;
    if (!free && (total || award)) {
      state.roundEvents = prior?.roundEvents ?? { free: false };
      if (award) state.roundEvents.free = true;
    }
    if (!paid) state.fstc = { ...previous.fstc, [st]: (previous.fstc[st] ?? 0) + 1 };
    if (free) {
      const fs = previous.fs!;
      state.fs = {
        s: fs.s - (st === config.free ? 1 : 0) + award,
        ts: fs.ts + award, as: award, aw: (Math.round(fs.aw * 100) + payout) / 100,
      };
    } else if (award) state.fs = { s: award, ts: award, as: 0, aw: 0 };
    state.nst = payout ? (free ? config.freeCascade : config.cascade) : state.fs?.s ? config.free : config.base;
    state.ge = [state.nst === config.free ? 2 : 1, 11];
    state.tb = debit / 100;
    state.tw = state.ctw = payout / 100;
    state.np = (payout - debit) / 100;
    state.aw = ((paid ? 0 : Math.round(previous.aw * 100)) + payout) / 100;
    state.ssaw = ((prior ? Math.round(prior.ssaw * 100) : 0) + payout) / 100;
    state.blb = (balanceAfterDebit + debit) / 100;
    state.blab = balanceAfterDebit / 100;
    state.bl = (balanceAfterDebit + payout) / 100;
    state.gwt = this.winTier(payout, bet);
    state.hashr = hashResult(state, bet, payout);
    return { state, payout };
  }

  /** 使用服务提供的毫秒时间和已结算结果生成逐把记录，不再开奖。 */
  genRecord(state: State, bt: number) {
    return { tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt, gd: historyDetail(state) };
  }
}
