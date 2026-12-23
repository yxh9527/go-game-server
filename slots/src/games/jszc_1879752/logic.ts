import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import { SlotGameInfoResponse, type FortuneSnakeBetRequest } from "../../proto/1879752";
import { config } from "./config";
import { evaluate, rollSymbols, stacked } from "./utils";

// generateRound 同步生成整局；原始停轴只在本次候选内传递，不写入 JSON 快照或 protobuf。
const stops = Symbol("stops");
type State = SlotGameInfoResponse & {
  [stops]?: number[][];
  // 逐把历史独有的原盘停转提示、首把记录所需的整局事件，随服务端快照持久化。
  itr?: boolean;
  stackedEnd?: boolean;
};

export class Logic extends BaseLogic<FortuneSnakeBetRequest, State> {
  /** 入场展示普通初盘；重连只回显已经播放的盘面，余额以服务端传入的分为准。 */
  gameInfo(cents: number, previous?: State, currency = "PGC"): SlotGameInfoResponse {
    const bl = cents / 100;
    const current = previous ?? SlotGameInfoResponse.create({
      sid: "0", psid: "0", st: config.base, nst: config.base, wt: "C", wk: "0_C",
      cs: 0.3, ml: 2, rl: [...config.initial.rl], ifsw: config.initial.ifsw, bl,
    });
    const { [stops]: _stops, itr: _itr, stackedEnd: _end, ...visible }: State = current;
    return {
      ...visible,
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {},
        cs: config.coinCents.map((c) => c / 100), ml: [...config.levels],
        mxl: config.lines.length, wt: config.thresholds, maxwm: { Value: config.maxWinMultiplier },
      },
    };
  }

  /** 无新增或填满十格后结清；不能凭当前有线奖判断结束。 */
  complete(state: State) {
    return state.nst === config.base;
  }

  /** 整局事件合并重转与终盘事件；预占时只上报已经可见的首把。 */
  events(first: State, count: number) {
    if (count === 1) return first.ge;
    return first.stackedEnd ? [2, 3, 11] : [1, 2, 11];
  }

  /** 当前规则未开启 gcs.ab。只接收常规档位，重转沿用主注，返回扣费分数。 */
  protected stake({ cs, ml, ab }: FortuneSnakeBetRequest, previous: State) {
    if (ab !== 0 || !config.coinCents.some((c) => cs === c / 100) || !config.levels.some((n) => ml === n)) {
      throw new SpinError("INVALID_STAKE");
    }
    if (previous.nst === config.respin) {
      if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
      return 0;
    }
    return Math.round(cs * 100) * ml * config.lines.length;
  }

  /** 按时间顺序预抽本局停轴，含无新增的最后一盘，不计算中奖或派彩。 */
  protected genSymbol(random: RandomInt): number[][] {
    return rollSymbols(random);
  }

  /** 按原始停轴推进一把。模式保留已有图案，首把外轴全空时从后续落符确定所选图案。 */
  protected resolve(
    request: FortuneSnakeBetRequest,
    previous: State,
    sid: string,
    balanceAfterDebit: number,
    random: RandomInt,
  ) {
    const { cs, ml, pf, wk } = request;
    const st = previous.nst;
    const respin = st === config.respin;
    const turn = respin ? (previous.fstc[st] ?? 0) + 1 : 0;
    const boards = respin ? previous[stops] : this.genSymbol(random);
    if (!boards?.[turn]) throw new SpinError("MISSING_REEL_STOP");
    const rl = boards[turn];
    const ifsw = stacked(rl);
    const blank = rl.includes(config.blank);
    const irfs = !blank && ifsw && config.outer.every((p) => rl[p] === rl[0]);
    const feature = respin || blank || irfs;
    const state: State = SlotGameInfoResponse.create();
    if (feature) {
      const final = boards[boards.length - 1];
      const pos = config.outer.find((p) => final[p] !== config.blank);
      if (pos === undefined) throw new SpinError("MISSING_CHOSEN_SYMBOL");
      state.rcs = respin ? previous.rcs : final[pos];
      let added = false;
      for (let p = 0; p < rl.length; p++) {
        if (p === 3 || p === 11) continue;
        if (respin && previous.rl[p] !== config.blank && previous.rl[p] !== rl[p]) {
          throw new SpinError("HELD_SYMBOL_CHANGED");
        }
        if (rl[p] === config.blank) continue;
        if (rl[p] !== (p >= 4 && p <= 7 ? config.wild : state.rcs)) {
          throw new SpinError("INVALID_FEATURE_SYMBOL");
        }
        if (!respin || previous.rl[p] === config.blank) added = true;
      }
      state.itff = added && !irfs;
      if (state.itff) {
        const next = boards[turn + 1];
        if (!next) throw new SpinError("MISSING_REEL_STOP");
        state[stops] = boards;
        state.itr = rl.every((v, p) => v === next[p]);
        if (!respin) state.stackedEnd = stacked(final);
      }
    } else {
      // 客户端 isTeaser 是独立的旋转预告，不参与判奖。
      state.it = random(config.paidCount - config.featureCount) < config.teaserCount;
    }
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.lines.length;
    const debit = respin ? 0 : bet;
    state.rl = rl;
    state.ifsw = ifsw;
    state.irfs = irfs;
    const payout = evaluate(state, unit, turn);
    const tw = payout / 100;
    Object.assign(state, {
      sid, psid: respin ? previous.psid : sid, st, nst: state.itff ? config.respin : config.base,
      cs, ml, pf, wk, wt: "C", ge: [state.itff ? 2 : ifsw ? 3 : 1, 11],
      fstc: respin ? { [st]: turn } : {},
      cwc: payout ? previous.cwc + 1 : 0,
      pcwc: payout && !respin ? previous.pcwc + 1 : 0,
      blb: (balanceAfterDebit + debit) / 100,
      blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100,
      tb: debit / 100, tbb: bet / 100, np: (payout - debit) / 100, tw, ctw: tw, aw: tw,
    } satisfies Partial<SlotGameInfoResponse>);
    return { state, payout };
  }

  /** 只投影已结算的响应，展开列表包装并补齐历史专属的原盘和停转提示。 */
  genRecord(state: State, bt: number) {
    const { [stops]: _stops, stackedEnd: _end, ci: _ci, ...detail } = state;
    const wins = Object.entries(state.wp);
    return {
      tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt,
      gd: {
        ...detail,
        orl: state.rl, itr: state.itr ?? false,
        wp: wins.length ? Object.fromEntries(wins.map(([key, list]) => [key, list.Value])) : null,
        lw: wins.length ? state.lw : null,
        rwsp: JSON.parse(state.rwsp) as Record<string, number> | null,
        fstc: state.st === config.respin ? state.fstc : null,
        pmt: null, ab: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
      },
    };
  }
}
