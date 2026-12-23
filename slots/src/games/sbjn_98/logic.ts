import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import type { RoundGame } from "../../core/round";
import { SlotCommonResponse, type FortuneOxBetRequest } from "../../proto/98";
import { config } from "./config";
import { evaluate, rollBoard } from "./utils";

// 整局预生成期间共享的历史摘要。服务层结清时只把首把和把数传给 events。
type State = SlotCommonResponse & { round?: { finalEvent: number } };

export class Logic extends BaseLogic<FortuneOxBetRequest, State>
  implements RoundGame<FortuneOxBetRequest, State> {
  /** 建立初盘或恢复已展示的盘面，钱包金额由服务层以分传入。 */
  gameInfo(cents: number, previous?: State, currency = "PGC"): SlotCommonResponse {
    const bl = cents / 100;
    const current: State = previous ?? SlotCommonResponse.create({
      sid: "0", psid: "0", st: config.base, nst: config.base, wt: "C", wk: "0_C",
      cs: 0.3, ml: 2, rl: [...config.initial], bl,
    });
    const { round: _round, ...visible } = current;
    return {
      ...visible,
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {},
        cs: config.coinCents.map((coin) => coin / 100), ml: [...config.levels],
        mxl: config.lines.length, wt: config.thresholds, maxwm: { Value: config.maxWinMultiplier },
      },
    };
  }

  /** 福牛模式中奖后回到付费状态，末把仍保留重转次数。 */
  complete(state: State) {
    return state.nst === config.base;
  }

  /** 首把预占只展示当前事件，结清时合并重转与末把的普通奖或十倍奖事件。 */
  events(first: State, count: number) {
    if (count === 1) return first.ge;
    return first.round!.finalEvent === 3 ? [2, 3, 11] : [1, 2, 11];
  }

  /** 校验档位并返回整局下注分数，重转必须沿用原档位且不再扣费。 */
  protected stake({ cs, ml }: FortuneOxBetRequest, previous: State) {
    const coin = config.coinCents.find((c) => cs === c / 100);
    if (!coin || !config.levels.some((level) => level === ml)) throw new SpinError("INVALID_STAKE");
    if (previous.nst === config.respin) {
      if (previous.cs !== cs || previous.ml !== ml) throw new SpinError("FREE_STAKE_LOCKED");
      return 0;
    }
    return coin * ml * config.lines.length;
  }

  /** 根据本把是否处于福牛模式生成全部盘面，回放仅替换这里的停轴。 */
  protected genSymbol(ox: boolean, random: RandomInt) {
    return rollBoard(ox, random);
  }

  /** 首把随机选择福牛、预告或普通旋转。福牛未中则继续同局重转，直到首次派彩。 */
  protected resolve(
    { cs, ml, pf, wk }: FortuneOxBetRequest,
    previous: State,
    sid: string,
    balanceAfterDebit: number,
    random: RandomInt,
  ) {
    const st = previous.nst;
    const respin = st === config.respin;
    const draw = respin ? 0 : random(config.draws);
    const ox = draw < config.oxWeight;
    const turn = respin ? previous.rc : 0;
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.lines.length;
    const debit = respin ? 0 : bet;
    const state: State = SlotCommonResponse.create();
    state.rl = this.genSymbol(ox, random);
    const payout = evaluate(state, unit, turn, ox);
    const tw = payout / 100;
    const rf = ox && !payout;
    const event = rf ? 2 : state.im ? 3 : 1;
    if (rf) state.round = respin ? previous.round : { finalEvent: event };
    if (rf || respin) state.rc = turn + 1;
    if (respin) {
      state.fstc[st] = turn;
      if (!rf && previous.round) previous.round.finalEvent = event;
    }
    if (!state.im) {
      state.wc = previous.wc;
      for (const id of state.rl) if (id === config.wild) state.wc++;
    }
    Object.assign(state, {
      sid, psid: respin ? previous.psid : sid,
      st, nst: rf ? config.respin : config.base,
      pf, wk, wt: "C", cs, ml,
      rf, rtf: !ox && !state.fs && draw < config.oxWeight + config.teaserWeight,
      itw: !respin && !state.im,
      ge: [event, 11],
      blb: (balanceAfterDebit + debit) / 100,
      blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100,
      tb: debit / 100, tbb: bet / 100, np: (payout - debit) / 100,
      tw, ctw: tw, aw: tw,
      cwc: payout ? previous.cwc + 1 : 0,
      pcwc: payout && !respin ? previous.pcwc + 1 : 0,
    } satisfies Partial<SlotCommonResponse>);
    return { state, payout };
  }

  /** 将已结算响应投影为历史记录，展开 protobuf 列表和赔率字符串，不重新计奖。 */
  genRecord(state: State, bt: number) {
    const { round: _round, ci: _ci, ...detail } = state;
    return {
      tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt,
      gd: {
        ...detail,
        wp: state.tw ? Object.fromEntries(Object.entries(state.wp).map(([k, v]) => [k, v.Value])) : null,
        lw: state.tw ? state.lw : null,
        rwsp: JSON.parse(state.rwsp) as Record<string, number> | null,
        fstc: state.st === config.respin ? state.fstc : null,
        pmt: null, ab: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
      },
    };
  }
}
