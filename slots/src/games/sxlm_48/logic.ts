import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse, type DoubleFortuneBetRequest } from "../../proto/48";
import { config } from "./config";
import { evaluate, hashResult, historyDetail, multiply, rollBoard } from "./utils";

export class Logic extends BaseLogic<DoubleFortuneBetRequest, SlotCommonResponse> {
  /** 返回入场或重连所需的盘面和配置；有上局状态时保留盘面，钱包余额始终取当前值。 */
  gameInfo(balance: number, previous?: SlotCommonResponse, currency = "PGC") {
    const bl = balance / 100;
    const current =
      previous ??
      SlotCommonResponse.create({
        sid: "0",
        psid: "0",
        st: config.base,
        nst: config.base,
        wt: "C",
        wk: "0_C",
        cs: 0.3,
        ml: 2,
        rl: [...config.initial],
        bl,
      });
    return {
      ...current,
      ci: {
        bl,
        cc: currency,
        inwe: false,
        iuwe: false,
        gcs: {},
        cs: config.coinCents.map((c) => c / 100),
        ml: [...config.levels],
        mxl: config.lines.length,
        wt: config.thresholds,
        maxwm: { Value: config.maxWinMultiplier },
      },
    };
  }

  /** 末把可能仍带 fs，只有下一状态回到普通局才结清。 */
  complete(state: SlotCommonResponse) {
    return state.nst === config.base;
  }

  /** 免费局历史需标记完整的普通与免费阶段。 */
  events(first: SlotCommonResponse, count: number) {
    return count > 1 ? [config.base, config.free, 11] : first.ge;
  }
  /** 校验投注档位并返回应扣金额（分）；免费旋转沿用上局档位，不扣款。 */
  protected stake({ cs, ml }: DoubleFortuneBetRequest, previous: SlotCommonResponse) {
    if (!config.coinCents.some((c) => cs === c / 100) || !config.levels.some((n) => n === ml)) {
      throw new SpinError("INVALID_STAKE");
    }
    if (previous.nst === config.free) {
      if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
      return 0;
    }
    return Math.round(cs * 100) * ml * config.lines.length;
  }

  /** 按普通局或免费局规则生成一张 5×3 符号盘，不计算任何派彩。 */
  protected genSymbol(free: boolean, random: RandomInt) {
    return rollBoard(free, random);
  }

  /** 对已生成的盘面计算线奖、夺宝数和赢分等级；上下盘均中奖时才应用双盘倍率。 */
  protected outcome(
    { cs, ml }: DoubleFortuneBetRequest,
    bottomSymbols: number[],
    topSymbols?: number[],
  ) {
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.lines.length;
    const bottom = evaluate(bottomSymbols, unit);
    const top = topSymbols ? evaluate(topSymbols, unit) : undefined;
    const factor = top?.total && bottom.total ? config.multiplier : 1;
    if (top && factor > 1) {
      multiply(bottom, unit);
      multiply(top, unit);
    }
    const payout = (bottom.total + (top?.total ?? 0)) * factor;
    let scatter = 0;
    for (const id of bottom.panel.rl) if (id === config.scatter) scatter++;
    if (top) for (const id of top.panel.rl) if (id === config.scatter) scatter++;
    const { mw, bw, mgw, smgw } = config.thresholds;
    const gwt =
      payout >= bet * smgw
        ? 4
        : payout >= bet * mgw
          ? 3
          : payout >= bet * bw
            ? 2
            : payout >= bet * mw
              ? 1
              : -1;
    const rates = top ? { 0: top.rates, 1: bottom.rates } : { 0: bottom.rates };
    // 客户端 rwsp 是字符串，线赔付值保留一位小数。
    const rwsp = JSON.stringify(rates).replace(/:(\d+)(?=[,}])/g, ":$1.0");
    return { bottom: bottom.panel, top: top?.panel, bet, payout, scatter, factor, gwt, rwsp };
  }

  /** 推进免费旋转的触发、加转和结束，保留同局标识，并生成本次响应及派彩金额（分）。 */
  protected resolve(
    request: DoubleFortuneBetRequest,
    previous: SlotCommonResponse,
    sid: string,
    balanceAfterDebit: number,
    random: RandomInt,
  ) {
    const { cs, ml, pf, wk } = request;
    const st = previous.nst;
    const free = st === config.free;
    const turn = free ? (previous.fstc[st] ?? 0) + 1 : 0;
    const bottomSymbols = this.genSymbol(free, random);
    const topSymbols = free ? this.genSymbol(true, random) : undefined;
    const { bottom, top, bet, payout, scatter, factor, gwt, rwsp } = this.outcome(
      request,
      bottomSymbols,
      topSymbols,
    );
    const tw = payout / 100;
    const debit = free ? 0 : bet;
    const state = SlotCommonResponse.create();
    if (top) {
      const fs = previous.fs!;
      state.fs = {
        ...top,
        fsm: factor > 1 ? { Value: factor } : undefined,
        as: scatter ? { Value: scatter } : undefined,
        s: fs.s - 1 + scatter,
        ts: fs.ts + scatter,
        aw: (Math.round(fs.aw * 100) + payout) / 100,
      };
    } else if (scatter === config.trigger) {
      state.fs = {
        rl: [...config.initial],
        wp: {},
        lw: {},
        lwm: {},
        slw: [],
        nk: {},
        s: config.freeSpins,
        ts: config.freeSpins,
        aw: 0,
      };
    }
    const nst = state.fs?.s ? config.free : config.base;
    Object.assign(state, bottom, {
      sid,
      psid: free ? previous.psid : sid,
      st,
      nst,
      pf,
      wk,
      wt: "C",
      cs,
      ml,
      aw: ((free ? Math.round(previous.aw * 100) : 0) + payout) / 100,
      blb: (balanceAfterDebit + debit) / 100,
      blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100,
      tb: debit / 100,
      tbb: bet / 100,
      tw,
      np: (payout - debit) / 100,
      ge: [nst, 11],
      sc: free ? 0 : scatter,
      ctw: tw,
      cwc: payout ? previous.cwc + 1 : 0,
      pcwc: payout && !free ? previous.pcwc + 1 : 0,
      fstc: free ? { [st]: turn } : {},
      gwt,
      rwsp,
      hashr: hashResult(turn, bottom, top, bet, factor, payout),
    } satisfies Partial<SlotCommonResponse>);
    return { state, payout };
  }

  /** 用已结算的响应和服务层提供的毫秒时间戳，生成一条逐把投注历史记录。 */
  genRecord(state: SlotCommonResponse, bt: number) {
    return {
      tid: state.sid,
      tba: state.tb,
      twla: state.np,
      bl: state.bl,
      bt,
      gd: historyDetail(state),
    };
  }
}
