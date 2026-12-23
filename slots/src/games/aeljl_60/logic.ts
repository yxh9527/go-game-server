import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import type { RoundGame, SpinInput, SpinState } from "../../core/round";
import { config } from "./config";
import { evaluate, grade, hashResult, refill, roll, tumble, type Board, type Drop, type Panel } from "./utils";

// 本把可由盘面独立确定的事件与剩余次数变化。
type Transition = { added: number; delta: number; cascade: number | null; ge: number[] };
type FreeProgress = { aw: number; s: number; ts: number; m: number; nm: number; lwa: number; nosa: number };

// 60 是表单请求和 JSON 响应。使用公共投注输入，局内只保存结算与续转所需的业务状态。
export type State = SpinState & Panel & {
  st: number;
  nst: number;
  ge: number[];
  fstc: Record<number, number> | null;
  cwc: number;
  aw: number;
  ssaw: number;
  fs: FreeProgress | null;
  rs: Drop | null;
  tw: number;
  hashr: string;
  tb: number;
  np: number;
  history: { freeAt?: number };
};

/** 仅在连消结束时发放免费次数。新免费旋转消耗一次，免费连消不消耗。 */
export function advance(st: number, scatter: number, wins: boolean): Transition {
  const free = st === config.free || st === config.freeCascade;
  const added = !wins && scatter >= config.trigger
    ? config.freeSpins + (scatter - config.trigger) * config.extra : 0;
  const delta = added - Number(st === config.free);
  const cascade = wins ? (free ? config.freeCascade : config.cascade) : null;
  return { added, delta, cascade, ge: [free || added ? 2 : 1, 11] };
}

/** 返回整局下一阶段。最后一次免费旋转中奖时必须先完成它的所有连消。 */
export function nextStage(step: Transition, hasFree: boolean) {
  return step.cascade ?? (hasFree ? config.free : config.base);
}

/** 从已知的免费进度和本把未升倍奖金（分）计算新进度，触发把从一倍起算。 */
export function freeProgress(
  prior: FreeProgress | null,
  step: Transition,
  raw: number,
): FreeProgress | null {
  if (!prior && !step.added) return null;
  const m = prior?.nm ?? 1;
  return {
    aw: (Math.round((prior?.aw ?? 0) * 100) + raw * m) / 100,
    s: (prior?.s ?? 0) + step.delta,
    ts: (prior?.ts ?? 0) + step.added,
    m, nm: m + Number(raw > 0), lwa: raw / 100, nosa: step.added,
  };
}

export class Logic extends BaseLogic<SpinInput, State> implements RoundGame<SpinInput, State> {
  /** 入场时按分接收钱包余额；重连保留已展示盘面和本局进度。 */
  gameInfo(balance: number, previous?: State, currency = "PGC") {
    const bl = balance / 100;
    const initial = previous ?? {
      ...evaluate({ orl: [...config.initial], ebb: config.initialFrames }, 0).panel,
      sid: "0", psid: "0", st: config.base, nst: config.base, cs: 0.3, ml: 2,
      pf: 2, wk: "0_C", wt: "C", wid: 0, blb: bl, blab: bl, bl,
      tb: 0, tbb: 0, tw: 0, np: 0, aw: 0, ssaw: 0, ctw: 0, gwt: -1,
      fs: null, rs: null, fstc: null, cwc: 0, pcwc: 0, ge: [1, 11], hashr: "", history: {},
    };
    return {
      ...initial,
      ci: {
        bl, cc: currency, cs: config.coinCents.map(c => c / 100), ml: [...config.levels],
        mxl: config.baseBet, wt: config.thresholds, inwe: false, iuwe: false,
      },
    };
  }

  /** 最后一次免费旋转中奖仍有连消，须等下一状态回到普通旋转。 */
  complete(state: State) {
    return state.nst === config.base;
  }

  /** 共享整局服务只传首把和可见把数，按首次进入免费模式的位置合并历史事件。 */
  events(first: State, count: number) {
    const at = first.history.freeAt;
    return at !== undefined && at > 0 && at < count ? [1, 2, 11] : first.ge;
  }

  /** 校验档位并返回整数分，仅主旋转扣费，后续每次掉落与免费旋转均锁定原注。 */
  protected stake({ cs, ml }: SpinInput, previous: State) {
    if (!config.coinCents.some(c => cs === c / 100) || !config.levels.some(n => n === ml)) {
      throw new SpinError("INVALID_STAKE");
    }
    if (!this.complete(previous)) {
      if (previous.cs !== cs || previous.ml !== ml) throw new SpinError("FREE_STAKE_LOCKED");
      return 0;
    }
    return Math.round(cs * 100) * ml * config.baseBet;
  }

  /** 新旋转抽取整盘；连消复用前一把的保留格，只为缺口和银框抽图案。 */
  protected genSymbol(previous: State, random: RandomInt): Board & { rs: Drop | null } {
    const st = previous.nst;
    if (st === config.base || st === config.free) return { ...roll(st === config.free, random), rs: null };
    return tumble(previous, (pos, silver) => refill(pos, silver, st === config.freeCascade, random));
  }

  /** 用原始停轴判奖并推进整局。所有累计、升倍和余额更新均先用整数分计算。 */
  protected resolve(request: SpinInput, previous: State, sid: string, balanceAfterDebit: number, random: RandomInt) {
    const { cs, ml } = request;
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.baseBet;
    const st = previous.nst;
    const paid = st === config.base;
    const debit = paid ? bet : 0;
    const cascade = st === config.cascade || st === config.freeCascade;
    const prior = paid ? null : previous.fs;
    const board = this.genSymbol(previous, random);
    const { panel, raw, scatter } = evaluate(board, unit);
    const step = advance(st, scatter, raw > 0);
    const fs = freeProgress(prior, step, raw);
    const nst = nextStage(step, Boolean(fs?.s));
    const m = fs?.m ?? 1;
    const payout = raw * m;
    const fstc = paid ? null : { ...previous.fstc, [st]: (previous.fstc?.[st] ?? 0) + 1 };
    const turn = fstc ? Object.values(fstc).reduce((a, b) => a + b, 0) : 0;
    // 同一候选的历史元数据在预生成时共享，序列化后首把仍可独立生成事件。逐把 gd 不包含它。
    const history: State["history"] = paid ? {} : previous.history;
    if (step.added && !prior) history.freeAt = turn;
    const state = {
      ...panel, rs: board.rs, fs, history,
      sid, psid: paid ? sid : previous.psid, st, nst, ge: step.ge, fstc,
      cs, ml, pf: 2, wk: "0_C", wt: "C", wid: 0,
      blb: (balanceAfterDebit + debit) / 100, blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100,
      tb: debit / 100, tbb: bet / 100, tw: payout / 100, np: (payout - debit) / 100,
      aw: ((paid ? 0 : Math.round(previous.aw * 100)) + payout) / 100,
      ssaw: ((cascade ? Math.round(previous.ssaw * 100) : 0) + payout) / 100,
      ctw: payout / 100, cwc: raw ? (cascade ? previous.cwc + 1 : 1) : 0,
      pcwc: paid && raw ? 1 : 0, gwt: grade(payout, bet),
      hashr: hashResult(turn, panel, bet, m, payout),
      pmt: null, ab: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
    };
    return { state, payout };
  }

  /** 从已结算的业务结果投影 v2 逐把历史，时间为服务传入的毫秒值。 */
  genRecord(state: State, bt: number) {
    const { history: _, ...gd } = state;
    return { tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt, gd };
  }
}
