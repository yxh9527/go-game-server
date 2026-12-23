import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse, type HipHopPandaBetRequest } from "../../proto/68";
import { config } from "./config";
import { evaluate, isEntry, stopReel } from "./utils";

export class Logic extends BaseLogic<HipHopPandaBetRequest, SlotCommonResponse> {
  /** 初次入场使用静态盘面；重连只展示已下发状态，钱包余额按服务层传入的分更新。 */
  gameInfo(balance: number, previous?: SlotCommonResponse, currency = "PGC"): SlotCommonResponse {
    const bl = balance / 100;
    const current = previous ?? SlotCommonResponse.create({
      sid: "0", psid: "0", st: config.base, nst: config.base,
      wt: "C", wk: "0_C", cs: 0.3, ml: 2, rl: [...config.initial],
    });
    return {
      ...current,
      bl,
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {},
        cs: config.coinCents.map((c) => c / 100), ml: [...config.levels],
        mxl: config.lines.length, wt: config.thresholds, maxwm: { Value: config.maxWinMultiplier },
      },
    };
  }

  /** 福鼠模式持续至首次中奖，回到付费状态才结清。 */
  complete(state: SlotCommonResponse) {
    return state.nst === config.base;
  }

  /** 整局历史在发生重转时同时标记主旋转和福鼠模式。 */
  events(first: SlotCommonResponse, count: number) {
    return count > 1 ? [config.base, config.respin, 11] : first.ge;
  }

  /** 校验筹码和倍数；重转锁定原注，仅主旋转扣取五条线的成本（分）。 */
  protected stake({ cs, ml }: HipHopPandaBetRequest, previous: SlotCommonResponse) {
    const coin = config.coinCents.find((c) => c / 100 === cs);
    if (!coin || !config.levels.some((level) => level === ml)) throw new SpinError("INVALID_STAKE");
    if (previous.nst === config.respin) {
      if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
      return 0;
    }
    return coin * ml * config.lines.length;
  }

  /** 一次生成三轴；入场和重转固定中轴，普通旋转各轴可自然停出整列百搭。 */
  protected genSymbol(respin: boolean, random: RandomInt): number[] {
    const rl: number[] = [];
    const { paid, entries, normal, stackedWild } = config.frequencies;
    if (respin || random(paid) < entries) {
      const reels = respin ? config.respinReels : config.entryReels;
      stopReel(rl, reels[0], random);
      rl.push(config.wild, config.wild, config.wild);
      stopReel(rl, reels[1], random);
    } else {
      for (const [col, reel] of config.reels.entries()) {
        if (random(normal) < stackedWild[col]) rl.push(config.wild, config.wild, config.wild);
        else stopReel(rl, reel, random);
      }
    }
    return rl;
  }

  /** 重算本把线奖和状态。福鼠模式清空百搭收集，重转不增加付费连赢次数。 */
  protected resolve(
    { cs, ml, pf, wk }: HipHopPandaBetRequest,
    previous: SlotCommonResponse,
    sid: string,
    balanceAfterDebit: number,
    random: RandomInt,
  ) {
    const st = previous.nst;
    const respin = st === config.respin;
    const turn = respin ? (previous.fstc[st] ?? 0) + 1 : 0;
    const rl = this.genSymbol(respin, random);
    const feature = respin || isEntry(rl);
    const { bet, payout, wilds, wp, lw, hashr, gwt, rwsp } = evaluate(rl, Math.round(cs * 100) * ml, turn);
    const debit = respin ? 0 : bet;
    const tw = payout / 100;
    const ir = feature && !payout;
    const nst = ir ? config.respin : config.base;
    const state = SlotCommonResponse.create();
    Object.assign(state, {
      sid, psid: respin ? previous.psid : sid, st, nst, pf, wk, wt: "C", cs, ml,
      rl, wp, lw, hashr, gwt, rwsp, ir,
      // isShowTease 只控制普通旋转的演出，不参与停轴、判线或状态转移。
      ist: !feature && random(config.frequencies.normal) < config.frequencies.tease,
      itw: !feature,
      wc: feature ? 0 : previous.wc + wilds,
      fstc: respin ? { [st]: turn } : {},
      cwc: payout ? previous.cwc + 1 : 0,
      pcwc: payout && !respin ? previous.pcwc + 1 : 0,
      ge: [nst, 11],
      blb: (balanceAfterDebit + debit) / 100,
      blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100,
      tb: debit / 100, tbb: bet / 100, tw, ctw: tw, np: (payout - debit) / 100,
      // 福鼠入场及未结束的重转均无奖，因此本局只可能在末把产生派彩。
      aw: tw,
    } satisfies Partial<SlotCommonResponse>);
    return { state, payout };
  }

  /** 只投影已结算状态，展开列表包装并补足 BetHistory 独有字段；bt 为毫秒。 */
  genRecord(state: SlotCommonResponse, bt: number) {
    const { ci: _ci, ...spin } = state;
    const gd = {
      ...spin,
      wp: state.tw ? Object.fromEntries(Object.entries(state.wp).map(([k, v]) => [k, v.Value])) : null,
      lw: state.tw ? state.lw : null,
      rwsp: state.rwsp ? JSON.parse(state.rwsp) as Record<string, number> : null,
      fstc: state.st === config.respin ? state.fstc : null,
      idr: !state.itw, rc: state.fstc[config.respin] ?? 0,
      orl: null, ab: null, pmt: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
    };
    return { tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt, gd };
  }
}
