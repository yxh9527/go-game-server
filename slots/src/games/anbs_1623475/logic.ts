import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse, type AnubisWrathBetRequest } from "../../proto/1623475";
import { config } from "./config";
import { evaluate, hashResult, lists, roll, winTier, type Board } from "./utils";

// 只进服务端快照，不进 protobuf。新增激活列依赖消除前的盘面；整局事件供首把汇总使用。
export type State = SlotCommonResponse & {
  inttmh?: boolean;
  eventsSeen?: { free: boolean; top: boolean };
};

export class Logic extends BaseLogic<AnubisWrathBetRequest, State> {
  /** 初次进入提供展示盘；重连保留已展示的旋转和进度，ci 余额取权威钱包（分）。 */
  gameInfo(balance: number, previous?: State, currency = "PGC") {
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
        bl,
        rl: [...config.initial.rl],
        orl: [...config.initial.orl],
        ttmrl: [...config.initial.ttmrl],
        ihttmrl: [...config.initial.ihttmrl],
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
        mxl: config.baseBet,
        wt: config.thresholds,
        maxwm: { Value: config.maxWinMultiplier },
      },
    };
  }

  /** 消除或免费旋转仍未结束时不结清整局。 */
  complete(state: State) {
    return state.nst === config.base;
  }

  /** 预生成时累计全局事件，资金首把只报告已展示的事件，不提前披露后续结果。 */
  events(first: State, count: number) {
    const ge = [1];
    if (count === 1 ? first.fs : first.eventsSeen?.free) ge.push(2);
    if (count === 1 ? first.ge.includes(3) : first.eventsSeen?.top) ge.push(3);
    ge.push(11);
    return ge;
  }

  /** 普通主转扣 20 份基础注，后续消除及免费旋转锁档且不扣款；本玩法未开放购买。 */
  protected stake({ cs, ml, fb }: AnubisWrathBetRequest, previous: State) {
    if (
      fb !== 0 ||
      !config.coinCents.some((c) => cs === c / 100) ||
      !config.levels.some((n) => n === ml)
    ) {
      throw new SpinError("INVALID_STAKE");
    }
    if (previous.nst === config.base) return Math.round(cs * 100) * ml * config.baseBet;
    if (previous.cs !== cs || previous.ml !== ml) throw new SpinError("FREE_STAKE_LOCKED");
    return 0;
  }

  /** 生成当前主盘及顶轴，连消时顶轴不重抽。 */
  protected genSymbol(st: number, previous: State | undefined, random: RandomInt): Board {
    return roll(st, previous, random);
  }

  /** 首把建立整局号，其余沿用；先停轴，再用相同的阶段结算推进整局。 */
  protected resolve(
    request: AnubisWrathBetRequest,
    previous: State,
    sid: string,
    balance: number,
    random: RandomInt,
  ) {
    const st = previous.nst;
    const board = this.genSymbol(st, previous, random);
    return this.settle(
      request,
      sid,
      balance,
      board,
      st,
      st === config.base ? sid : previous.psid,
      previous,
    );
  }

  /** 按分结算一把。免费阶段可独立计算一段连续旋转，此时累计量从区间起点计。 */
  protected settle(
    { cs, ml, pf, wk }: AnubisWrathBetRequest,
    sid: string,
    balance: number,
    board: Board,
    st: number,
    psid: string,
    previous?: State,
    freeTurns = 0,
  ) {
    const paid = st === config.base;
    const free = st === config.free || st === config.freeCascade;
    const falling = st === config.cascade || st === config.freeCascade;
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.baseBet;
    const debit = paid ? bet : 0;
    const { wp, lw, snww, rwsp, total, sc, columns } = evaluate(board.rl, unit);
    const priorWin = paid ? 0 : Math.round((previous?.aw ?? 0) * 100);
    const carried = falling && previous ? Math.round(previous.ssaw * 100) : 0;
    const remaining = bet * config.maxWinMultiplier - priorWin;
    const more = total > 0 && carried + total < remaining;

    // 没有任何路奖时仅展示阿努比斯；有路奖的旋转保留所有已激活列直到最后一跌。
    let activated = 0,
      inttmh = false;
    const ihttmrl = columns.map((present, col) => {
      const held = falling && previous?.ihttmrl[col];
      const active = held || (present && (falling || total > 0));
      if (active) activated += board.ttmrl[col];
      if (active && !held) inttmh = true;
      return active;
    });
    // 触发盘本身的倍数不存入免费模式；已有存量也只在本轮确实激活顶轴时参与乘奖。
    const inFeature = free && (previous?.st === config.free || previous?.st === config.freeCascade);
    const bank = inFeature ? previous.gm : 0;
    const gm = bank + (more ? 0 : activated);
    const pgm = more ? (inFeature ? previous.pgm : 0) : (previous?.gm ?? 0);
    const payout = more ? 0 : Math.min(remaining, (carried + total) * (activated ? gm : 1));
    const imw = payout === remaining;
    const subtotal = more ? carried + total : payout;
    const state: State = SlotCommonResponse.create();
    const award =
      !more && !imw && sc >= config.trigger
        ? config.freeSpins + (sc - config.trigger) * config.extraSpins
        : 0;
    if (free) {
      const fs = previous?.fs;
      state.fs = {
        s: imw ? 0 : (fs?.s ?? freeTurns) - Number(st === config.free) + award,
        ts: (fs?.ts ?? freeTurns) + award,
        as: award,
        aw: (Math.round((fs?.aw ?? 0) * 100) + payout) / 100,
      };
    } else if (award) {
      state.fs = { s: award, ts: award, as: 0, aw: 0 };
    }
    const nst = more
      ? free
        ? config.freeCascade
        : config.cascade
      : state.fs?.s
        ? config.free
        : config.base;
    const fstc: State["fstc"] = paid ? {} : { ...previous?.fstc };
    if (!paid) fstc[st] = (fstc[st] ?? 0) + 1;
    const ge = activated ? [3] : [];
    ge.push(nst === config.free ? 2 : 1, 11);
    // generateRound 在持久化前一次生成整局，所有把只共享这一份历史摘要。
    const eventsSeen = (!paid && previous?.eventsSeen) || { free: false, top: false };
    eventsSeen.free ||= !!state.fs;
    eventsSeen.top ||= activated > 0;
    Object.assign(state, board, {
      sid,
      psid,
      st,
      nst,
      cs,
      ml,
      pf,
      wk,
      wt: "C",
      ge,
      fstc,
      gwt: winTier(payout, bet),
      wp,
      lw,
      snww,
      rwsp,
      sc,
      orl: board.rl,
      gm,
      pgm,
      ihttmrl,
      inttmh,
      eventsSeen,
      imw,
      cwc: Number(payout > 0),
      ctw: (subtotal - carried) / 100,
      twbm: carried / 100,
      ssaw: subtotal / 100,
      aw: (priorWin + payout) / 100,
      blb: (balance + debit) / 100,
      blab: balance / 100,
      bl: (balance + payout) / 100,
      tb: debit / 100,
      tbb: bet / 100,
      tw: payout / 100,
      np: (payout - debit) / 100,
    } satisfies Partial<State>);
    state.hashr = hashResult(state, bet, payout);
    return { state, payout };
  }

  /** 仅投影已结算的响应，补齐历史独有的激活、消除字段及空值，时间为毫秒。 */
  genRecord(state: State, bt: number) {
    const { ci: _ci, eventsSeen: _events, ...spin } = state;
    const wp = lists(state.wp);
    const ich = [false, false, false, false, false];
    if (!wp) {
      for (let i = 0; i < state.rl.length; i++)
        if (state.rl[i] === config.anubis) ich[i >> 2] = true;
    }
    const gd = {
      ...spin,
      wp,
      ich,
      icc: !wp,
      ptbr: wp ? [...new Set(Object.values(wp).flat())] : null,
      lw: wp ? state.lw : null,
      snww: wp ? state.snww : null,
      rns: lists(state.rns),
      fs: state.fs ?? null,
      fstc: state.st === config.base ? null : state.fstc,
      rwsp: JSON.parse(state.rwsp) as Record<string, number> | null,
      ab: null,
      crtw: 0,
      pmt: null,
      fb: null,
      wbn: null,
      wfg: null,
      ocr: null,
      mr: null,
    };
    return { tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt, gd };
  }
}
