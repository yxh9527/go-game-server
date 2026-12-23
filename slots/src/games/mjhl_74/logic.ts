import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import {
  SlotCommonResponse as State,
  type MahjongWays2BetRequest as Request,
} from "../../proto/74";
import { config, type Stage } from "./config";
import {
  drop,
  evaluate,
  hashResult,
  historyDetail,
  nextStage,
  type Board,
  type Spin,
} from "./utils";

export class Logic extends BaseLogic<Request, Spin> {
  /** 入场展示静态盘面，重连保留已播放的盘面并刷新当前钱包。 */
  gameInfo(cents: number, previous?: Spin, currency = "PGC"): Spin {
    const bl = cents / 100;
    const spin: Spin =
      previous ??
      State.create({
        sid: "0",
        psid: "0",
        st: config.base,
        nst: config.base,
        cs: 0.3,
        ml: 2,
        wk: "0_C",
        wt: "C",
        wm: 1,
        gwt: -1,
        orl: [...config.initial.orl],
        rl: [...config.initial.rl],
        ssb: { ...config.initial.ssb },
        ss: { ...config.initial.ss },
        bl,
      });
    const { round, reelSet, ...current } = spin;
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
      },
    };
  }

  /** 免费末转若中奖仍需完成掉落，直到下一把恢复付费才结清。 */
  complete(state: State) {
    return state.nst === config.base;
  }

  /** 仅在已展示免费旋转后增加事件 2，普通连消不计为免费模式。 */
  events(first: Spin, count: number) {
    const freeAt = first.round?.freeAt;
    return freeAt !== undefined && count > freeAt ? [1, 2, 11] : first.ge;
  }

  /** 校验档位与附加投注，返回应扣的整数分。所有续转锁定首把档位。 */
  protected stake({ cs, ml, fb, ab }: Request, previous: State) {
    if (
      fb !== 0 ||
      ab !== 0 ||
      !config.coinCents.some((c) => cs === c / 100) ||
      !config.levels.some((level) => ml === level)
    )
      throw new SpinError("INVALID_STAKE");
    if (previous.nst !== config.base) {
      if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
      return 0;
    }
    return Math.round(cs * 100) * ml * config.baseBet;
  }

  /** 按当前阶段和轴抽取新牌；免费第三轴的全轴标记由铺盘统一处理。 */
  protected genSymbol(
    st: Stage,
    pos: number,
    allowScatter: boolean,
    random: RandomInt,
    reelSet: number,
  ) {
    const reel = config.reels[st][reelSet][Math.floor(pos / config.rows)];
    const start = allowScatter ? 0 : reel[0];
    const draw = start + random(reel[reel.length - 1] - start);
    let index = 0;
    while (draw >= reel[index]) index++;
    const gold = index >= 10;
    return { symbol: gold ? index - 8 : index + 1, gold };
  }

  /** 新转按列编号。掉落只补空位，从下往上、同层从右往左接续幸存金牌的最大编号。 */
  protected board(st: Stage, previous: State, random: RandomInt, reelSet: number): Board {
    const { rows, heights } = config;
    const free = st === config.free || st === config.freeCascade;
    // 免费第三轴的 ssb 覆盖缓冲格及夺宝所在格，夺宝本身始终按原牌判定。
    if (st === config.base || st === config.free) {
      const orl: number[] = [],
        ssb: State["ssb"] = {};
      let key = 0;
      for (let col = 0; col < heights.length; col++) {
        let scatter = false;
        for (let row = 0; row < rows; row++) {
          const pos = col * rows + row;
          const visible = row > 0 && row <= heights[col];
          const tile = this.genSymbol(st, pos, !visible || !scatter, random, reelSet);
          orl.push(tile.symbol);
          if (tile.gold || (free && col === 2)) ssb[++key] = pos;
          if (visible && tile.symbol === config.scatter) scatter = true;
        }
      }
      return { orl, ssb };
    }
    const { orl, ssb, rs, last } = drop(previous);
    let key = last;
    for (let depth = 1; depth <= heights[2]; depth++) {
      for (let col = heights.length - 1; col >= 0; col--) {
        const symbols = rs.rns[col].Value;
        const row = symbols.length - depth;
        if (row < 0) continue;
        const pos = col * rows + row;
        const tile = this.genSymbol(st, pos, true, random, reelSet);
        orl[pos] = symbols[row] = tile.symbol;
        if (tile.gold || (free && col === 2)) {
          ssb[++key] = pos;
          rs.rnss[col].Value.push(row);
        }
      }
    }
    return { orl, ssb, rs };
  }

  /** 判定单盘并计算本把金额（分）及免费次数增量，连消停止时才兑现夺宝。 */
  protected outcome(
    { cs, ml, wk, pf }: Request,
    board: Board,
    st: Stage,
    depth: number,
    turn: number,
    sid: string,
    psid: string,
    balanceAfterDebit: number,
  ) {
    const state: Spin = Object.assign(State.create(), board);
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.baseBet;
    const paid = st === config.base;
    const debit = paid ? bet : 0;
    const free = st === config.free || st === config.freeCascade;
    const multipliers = free ? config.freeMultipliers : config.multipliers;
    const mi = Math.min(depth, multipliers.length - 1);
    const wm = multipliers[mi];
    const payout = evaluate(state, unit) * wm;
    const nosa =
      !payout && state.sc >= config.trigger
        ? config.freeSpins + config.extraSpins * (state.sc - config.trigger)
        : 0;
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
    Object.assign(state, {
      sid,
      psid,
      st,
      pf,
      wk,
      wt: "C",
      cs,
      ml,
      mi,
      wm,
      gwt,
      blb: (balanceAfterDebit + debit) / 100,
      blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100,
      tb: debit / 100,
      tbb: bet / 100,
      tw: payout / 100,
      ctw: payout / 100,
      np: (payout - debit) / 100,
      ge: [st === config.free ? 2 : 1, 11],
      cwc: payout ? depth + 1 : 0,
      pcwc: paid && payout ? 1 : 0,
      hashr: hashResult(state, turn, bet, payout),
    } satisfies Partial<State>);
    if (!paid) state.fstc[st] = 1;
    const freeDelta =
      free || nosa
        ? {
            aw: free ? state.tw : 0,
            ts: nosa,
            s: nosa - Number(st === config.free),
            nosa,
          }
        : undefined;
    return { state, payout, freeDelta };
  }

  /** 使用上一把生成的状态推进整局、单次连消和免费累计，免费新转重置本转乘数。 */
  protected resolve(
    request: Request,
    previous: Spin,
    sid: string,
    balanceAfterDebit: number,
    random: RandomInt,
  ) {
    const st = previous.nst as Stage;
    const paid = st === config.base;
    const cascade = st === config.cascade || st === config.freeCascade;
    const counts = previous.fstc;
    const turn = paid ? 0 : 1 + (counts[4] ?? 0) + (counts[21] ?? 0) + (counts[22] ?? 0);
    // 一次新转选定五轴组合，后续所有连消使用同组补牌分布。
    const groups =
      config.reelGroups[
        st === config.free || st === config.freeCascade ? config.free : config.base
      ];
    const reelSet = cascade ? previous.reelSet! : Number(random(groups[1]) >= groups[0]);
    const board = this.board(st, previous, random, reelSet);
    const { state, payout, freeDelta } = this.outcome(
      request,
      board,
      st,
      cascade ? previous.cwc : 0,
      turn,
      sid,
      paid ? sid : previous.psid,
      balanceAfterDebit,
    );
    if (!paid) {
      for (const key in counts) state.fstc[key] = (state.fstc[key] ?? 0) + counts[key];
    }
    state.aw = ((paid ? 0 : Math.round(previous.aw * 100)) + payout) / 100;
    state.ssaw = ((cascade ? Math.round(previous.ssaw * 100) : 0) + payout) / 100;
    if (freeDelta) {
      const prior = paid ? undefined : previous.fs;
      state.fs = {
        aw: (Math.round((prior?.aw ?? 0) * 100) + Math.round(freeDelta.aw * 100)) / 100,
        s: (prior?.s ?? 0) + freeDelta.s,
        ts: (prior?.ts ?? 0) + freeDelta.ts,
        nosa: freeDelta.nosa,
      };
    }
    state.nst = nextStage(st, payout > 0, !!state.fs?.s);
    if (payout) state.reelSet = reelSet;
    if (paid && !this.complete(state)) state.round = {};
    if (!paid && previous.round) {
      if (st === config.free) previous.round.freeAt ??= turn;
      else if (st === config.cascade) state.round = previous.round;
    }
    return { state, payout };
  }

  /** 只用已结算的协议字段和投注时间生成逐把历史，排除预生成时的整局元数据。 */
  genRecord(state: Spin, bt: number) {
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
