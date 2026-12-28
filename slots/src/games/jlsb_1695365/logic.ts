import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse, type FortuneDragonBetRequest } from "../../proto/1695365";
import { config } from "./config";
import { evaluate, historyDetail, rollBoard, rollMultiplier } from "./utils";

interface Roll {
  rl: number[];
  dragon: boolean;
}

export class Logic extends BaseLogic<FortuneDragonBetRequest, SlotCommonResponse> {
  /** 返回初盘或上次状态的展示副本；不改已结算结果，余额取服务层当前余额。 */
  gameInfo(balance: number, previous?: SlotCommonResponse, currency = "PGC"): SlotCommonResponse {
    const bl = balance / 100;
    const current = previous ?? SlotCommonResponse.create({
      sid: "0",
      psid: "0",
      st: config.base,
      nst: config.base,
      pf: 2,
      wt: "C",
      wk: "0_C",
      cs: 0.3,
      ml: 2,
      rl: [...config.initial.rl],
      gm: config.initial.gm,
      mf: {
        mt: [...config.initial.mf.mt],
        ms: [...config.initial.mf.ms],
        mi: [...config.initial.mf.mi],
      },
    });
    // 旧版首格抽到重复时，连续空格在判线时与百搭 0 等效，存储后变成 null。
    // 只在重连展示中按原判线语义编码，不改原盘、校验串、倍率或中奖明细。
    const rl = current.rl[0] == null ? current.rl.map((symbol) => symbol ?? 0) : current.rl;
    return {
      ...current,
      rl,
      bl,
      ci: {
        bl,
        cc: currency,
        inwe: false,
        iuwe: false,
        gcs: {},
        cs: config.coinCents.map((cents) => cents / 100),
        ml: [...config.levels],
        mxl: config.lines.length,
        wt: config.thresholds,
        maxwm: { Value: config.maxWinMultiplier },
      },
    };
  }

  /** 只有回到普通状态才表示整局已经走完。 */
  complete(state: SlotCommonResponse) {
    return state.nst === config.base;
  }

  /** 含财富旋转的整局历史标记主游戏和免费阶段。 */
  events(first: SlotCommonResponse, count: number) {
    return count > 1 ? [config.base, config.free, 11] : first.ge;
  }

  /** 校验下注档位；财富旋转锁定主旋转档位且不再次扣款。 */
  protected stake({ cs, ml }: FortuneDragonBetRequest, previous: SlotCommonResponse) {
    const cents = config.coinCents.find((value) => value / 100 === cs);
    if (cents === undefined || !config.levels.some((level) => level === ml)) throw new SpinError("INVALID_STAKE");
    if (previous.nst === config.free) {
      if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
      return 0;
    }
    return cents * ml * config.lines.length;
  }

  /** 只生成当前把的三列盘面，正式判奖在 resolve 中完成。 */
  protected genSymbol(free: boolean, random: RandomInt): Roll {
    return rollBoard(free, random);
  }

  /** 根据盘面模式生成底部倍数轴；测试子类用样本中的原始轴值覆盖它。 */
  protected genMultiplier(roll: Roll, random: RandomInt) {
    return rollMultiplier(roll.dragon, random);
  }

  /** 预告动画是独立展示随机，不改变盘面、派彩或免费状态。 */
  protected genTease(random: RandomInt) {
    return random(1000) < 31;
  }

  /** 依据盘面和倍数轴推进主旋转或财富旋转，并生成正式响应。 */
  protected resolve(
    request: FortuneDragonBetRequest,
    previous: SlotCommonResponse,
    sid: string,
    balanceAfterDebit: number,
    random: RandomInt,
  ) {
    const free = previous.nst === config.free;
    const turn = free ? (previous.fstc[config.free] ?? 0) + 1 : 0;
    const roll = this.genSymbol(free, random);
    const { mf, gm } = this.genMultiplier(roll, random);
    const unit = Math.round(request.cs * 100) * request.ml;
    const { bet, payout, wp, lw, rwsp, hashr, gwt } = evaluate(
      roll.rl,
      unit,
      gm,
      turn,
      free ? Math.round(previous.aw * 100) : 0,
    );
    const debit = free ? 0 : bet;
    const nextFree = !free && roll.dragon ? config.fortuneSpins - 1 : free ? previous.fs!.s - 1 : 0;
    const totalFreeWin = free ? Math.round(previous.aw * 100) + payout : payout;
    const state = SlotCommonResponse.create({
      sid,
      psid: free ? previous.psid : sid,
      st: free ? config.free : config.base,
      nst: nextFree > 0 ? config.free : config.base,
      pf: request.pf,
      aw: totalFreeWin / 100,
      wid: 0,
      wt: "C",
      wk: request.wk,
      blb: (balanceAfterDebit + debit) / 100,
      blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100,
      tb: debit / 100,
      tbb: bet / 100,
      tw: payout / 100,
      np: (payout - debit) / 100,
      ml: request.ml,
      cs: request.cs,
      rl: roll.rl,
      ctw: payout / 100,
      cwc: payout ? previous.cwc + 1 : 0,
      fstc: free ? { [config.free]: turn } : {},
      pcwc: !free && payout ? previous.pcwc + 1 : 0,
      rwsp,
      hashr,
      gwt,
      wp,
      lw,
      gm,
      it: this.genTease(random),
      ssaw: payout / 100,
      ge: [free || roll.dragon ? config.free : config.base, 11],
      mf,
      fs: nextFree > 0 || free
        ? { s: nextFree, ts: config.fortuneSpins, aw: totalFreeWin / 100 }
        : undefined,
      swf: request.sw ? { Value: request.sw } : undefined,
    });
    return { state, payout };
  }

  /** 由已结算响应和投注时间生成一条历史记录，不重新开奖或扣款。 */
  genRecord(state: SlotCommonResponse, bt: number) {
    return { tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt, gd: historyDetail(state) };
  }
}
