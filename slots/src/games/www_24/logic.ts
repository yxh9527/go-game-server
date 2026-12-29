import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import type { RoundGame, SpinInput, SpinState } from "../../core/round";
import { config } from "./config";

export type Request = SpinInput & { bn: number };
export type Board = { frl: number[]; mp: number | null; pp: number | null };
const common = {
  st: 1, nst: 1, wid: 0, wt: "C", wk: "0_C", pmt: null, ab: null, fstc: null,
  fb: null, wbn: null, wfg: null, ocr: null, mr: null,
};
export type State = SpinState & Board & typeof common & {
  bn: number; mv: number | null; rl: number[]; pprl: number[] | null;
  wp: { 1: number[] } | null; lw: { 1: number } | null; rwsp: { 1: number } | null;
  pf: number; tb: number; tbb: number; tw: number; np: number; aw: number; ctw: number;
  cwc: number; pcwc: number; gwt: number; ge: number[] | null; hashr: string | null;
  ci?: { bl: number; cc: string };
};

/** 预先累计停位权重，每个轴只消耗一次随机数。 */
function cumulative(weights: readonly number[]) {
  let sum = 0;
  return weights.map(weight => sum += weight);
}
const reels = config.reels.map(reel => cumulative(reel.map(([, weight]) => weight)));
const positions = config.positionWeights.map(cumulative);

/** 返回随机落点所属的半开区间下标。 */
function stop(weights: number[], random: RandomInt) {
  const value = random(weights[weights.length - 1]);
  let lo = 0, hi = weights.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (value < weights[mid]) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** 同种骨头优先取三连奖，混合骨头只领一次最低档，空格不参与。 */
function linePrize([a, b, c]: number[], bn: number) {
  const table = config.payouts[bn - 1];
  if (a === b && b === c && a !== 7) return table[a];
  return a >= 4 && a <= 6 && b >= 4 && b <= 6 && c >= 4 && c <= 6 ? table[7] : 0;
}

/** 按总注的倍数计算客户端展示等级。 */
function grade(payout: number, debit: number) {
  const { bw, mgw, smgw } = config.thresholds;
  return payout >= debit * smgw ? 4 : payout >= debit * mgw ? 3 : payout >= debit * bw ? 2 : -1;
}

export class Logic extends BaseLogic<Request, State> implements RoundGame<Request, State> {
  /** 初盘沿用 init_24 的展示行；已玩过时保留最后一把，余额按当前钱包刷新。 */
  gameInfo(cents: number, previous?: State, currency = "PGC"): State {
    const bl = cents / 100;
    const ci = { bl, cc: currency };
    if (previous) return { ...previous, bl, ci };
    const { cs, ml, bn, rl, frl } = config.initial;
    return {
      ...common, sid: "0", psid: "0", cs, ml, bn, rl: [...rl], frl: [...frl], ci,
      wp: null, lw: null, rwsp: null, mv: null, mp: null, pp: null, pprl: null,
      gwt: 0, pf: 0, ge: null, hashr: null, cwc: 0, pcwc: 0, bl, blb: 0, blab: 0,
      tb: 0, tbb: 0, tw: 0, np: 0, aw: 0, ctw: 0,
    };
  }

  /** 三个押宝档均在本把结清，没有免费续转。 */
  complete() {
    return true;
  }

  /** 历史沿用本把的主游戏事件。 */
  events(first: State) {
    return first.ge!;
  }

  /** 同一个前驱重发时，押宝选项也必须与原注一致。 */
  matchesOptions(request: Request, last: State) {
    return request.bn === last.bn;
  }

  /** 校验币值、等级和押宝选项，按整数分收取整把总注。 */
  protected stake({ cs, ml, bn }: Request) {
    if (!config.coinCents.some(c => cs === c / 100) || !config.levels.some(n => n === ml) ||
        !Number.isInteger(bn) || bn < 1 || bn > config.payouts.length) {
      throw new SpinError("INVALID_STAKE");
    }
    return Math.round(cs * 100) * ml * bn;
  }

  /** 三轴按列停靠。翻倍轴和小狗扑停方向单独抽取，扑停不改变最终符号。 */
  protected genSymbol(bn: number, random: RandomInt): Board {
    const frl: number[] = [];
    for (let i = 0; i < reels.length; i++) {
      const window = config.reels[i][stop(reels[i], random)][0];
      frl.push(Math.floor(window / 100), Math.floor(window / 10) % 10, window % 10);
    }
    const mp = bn === 1 ? null : stop(positions[bn - 1], random);
    const action = random(4);
    return { frl, mp, pp: action < 2 ? null : action === 2 ? 1 : -1 };
  }

  /** 中行判奖。rwsp 已含押宝档，翻倍只乘一次，扑停前的空格仅供动画使用。 */
  protected resolve({ cs, ml, bn }: Request, _previous: State, sid: string, after: number, random: RandomInt) {
    const { frl, mp, pp: direction } = this.genSymbol(bn, random);
    const rl = [frl[1], frl[4], frl[7]];
    const mv = mp === null ? null : config.multipliers[bn - 1][mp];
    const prize = linePrize(rl, bn);
    const unit = Math.round(cs * 100) * ml;
    const debit = unit * bn;
    const payout = unit * prize * (mv ?? 1);
    const tw = payout / 100;
    const pp = prize ? direction : null;
    const pprl = pp === null ? null : frl.slice();
    if (pprl && pp !== null) {
      pprl[7 - pp] = frl[7];
      pprl[7] = 7;
    }
    // 每次付费都是独立的 psid；连续命中的新局不继承上一笔已结清的计数。
    const cwc = prize ? 1 : 0;
    const match = prize ? `R#${rl[0]}#001020#` : "";
    const amount = (debit / 100).toFixed(debit % 10 ? 2 : 1);
    const state: State = {
      ...common, sid, psid: sid, pf: 2, cs, ml, bn, frl, rl, mp, mv, pp, pprl,
      wp: prize ? { 1: [0, 1, 2] } : null, lw: prize ? { 1: tw } : null,
      rwsp: prize ? { 1: prize } : null, cwc, pcwc: cwc, ge: [1, 11], gwt: grade(payout, debit),
      tb: debit / 100, tbb: unit / 100, tw, aw: tw, ctw: tw, np: (payout - debit) / 100,
      blb: (after + debit) / 100, blab: after / 100, bl: (after + payout) / 100,
      hashr: `0:${rl.join(";")}#${match}MV#${amount}#MT#${ml}#MG#${tw}#`,
    };
    return { state, payout };
  }

  /** 逐把历史使用本服首版记录格式，版本标记只出现在 gd。 */
  genRecord(state: State, bt: number) {
    const gd = { ...state, _VERS_: 1 };
    return { tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt, gd };
  }
}
