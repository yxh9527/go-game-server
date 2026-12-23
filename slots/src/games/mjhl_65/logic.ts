import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse as State, type MahjongWaysBetRequest as Request } from "../../proto/65";
import { config, type Stage } from "./config";
import { drop, evaluate, hashResult, historyDetail, nextStage, type Board } from "./utils";

export class Logic extends BaseLogic<Request, State> {
  /** 初次进入使用静态展示盘；重连只更新当前余额和币种，不推进盘面。 */
  gameInfo(cents: number, previous?: State, currency = "PGC"): State {
    const bl = cents / 100;
    const current =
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

  /** 只有下一把需要重新下注时才结清，包括免费末转引发的最后一次连消。 */
  complete(state: State) {
    return state.nst === config.base;
  }

  /** 局事件是逐把阶段的并集；连消中才触发免费时，需要末把才能与纯连消区分。 */
  events(first: State, count: number, last = first) {
    return count > 1 && first.ge[0] !== last.ge[0] ? [1, 2, 11] : first.ge;
  }

  /** 校验普通投注；连消及免费阶段均锁定原档，不重复扣款。金额单位为分。 */
  protected stake({ cs, ml, ab, fb }: Request, previous: State) {
    if (
      ab !== 0 ||
      fb !== 0 ||
      !config.coinCents.some((c) => c / 100 === cs) ||
      !config.levels.some((n) => n === ml)
    )
      throw new SpinError("INVALID_STAKE");
    if (previous.nst !== config.base) {
      if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
      return 0;
    }
    return Math.round(cs * 100) * ml * config.baseBet;
  }

  /** 只抽一枚新牌及其金色标记；初盘同轴可见区不重复出夺宝，补牌独立抽取。 */
  protected genSymbol(st: Stage, pos: number, allowScatter: boolean, random: RandomInt) {
    const reel = config.reels[st][Math.floor(pos / 6)];
    const start = allowScatter ? 0 : reel[0];
    const draw = start + random(1000 - start);
    let symbol = 1;
    while (symbol <= 8 && draw >= reel[symbol - 1]) symbol++;
    const gold =
      symbol !== config.scatter && pos % 6 !== 5 && reel[8] > 0 && random(1000) < reel[8];
    return { symbol, gold };
  }

  /** 新转按下标编号；连消只填上方空位，按落入顺序从下往上、同层从右往左编号。 */
  protected board(st: Stage, previous: State, random: RandomInt): Board {
    if (st === config.base || st === config.free) {
      const orl: number[] = [],
        ssb: State["ssb"] = {};
      let key = 0;
      for (let col = 0; col < 5; col++) {
        let scatter = false;
        for (let row = 0; row < 6; row++) {
          const pos = col * 6 + row;
          const tile = this.genSymbol(st, pos, !scatter || row === 5, random);
          orl.push(tile.symbol);
          if (tile.gold) ssb[++key] = pos;
          if (row > 0 && tile.symbol === config.scatter) scatter = true;
        }
      }
      return { orl, ssb };
    }
    const { orl, ssb, rs, last } = drop(previous);
    let key = last;
    for (let depth = 1; depth <= 4; depth++) {
      for (let col = 4; col >= 0; col--) {
        const symbols = rs.rns[col].Value;
        const row = symbols.length - depth;
        if (row < 0) continue;
        const pos = 6 * col + row;
        const tile = this.genSymbol(st, pos, true, random);
        orl[pos] = symbols[row] = tile.symbol;
        if (tile.gold) {
          ssb[++key] = pos;
          rs.rnss[col].Value.push(row);
        }
      }
    }
    return { orl, ssb, rs };
  }

  /** 独立判定本盘、计算派彩（分）及免费次数变化；不读取前序累计金额。 */
  protected outcome(
    request: Request,
    board: Board,
    st: Stage,
    depth: number,
    turn: number,
    sid: string,
    psid: string,
    balanceAfterDebit: number,
  ) {
    const { cs, ml, wk, pf } = request;
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.baseBet;
    const debit = st === config.base ? bet : 0;
    const free = st === config.free || st === config.freeCascade;
    const multipliers = free ? config.freeMultipliers : config.multipliers;
    const mi = Math.min(depth, multipliers.length - 1);
    const wm = multipliers[mi];
    const state: State = Object.assign(State.create(), board);
    const payout = evaluate(state, unit) * wm;
    const nosa =
      !payout && state.sc >= config.trigger
        ? config.freeSpins + (state.sc - config.trigger) * config.extraSpins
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
      np: (payout - debit) / 100,
      ctw: payout / 100,
      ge: [free || nosa ? 2 : 1, 11],
      cwc: payout ? depth + 1 : 0,
      pcwc: payout && st === config.base ? 1 : 0,
      hashr: hashResult(state, turn, bet, payout),
    } satisfies Partial<State>);
    const freeDelta =
      free || nosa
        ? {
            aw: free ? state.tw : 0,
            s: nosa - Number(st === config.free),
            ts: nosa,
            nosa,
          }
        : undefined;
    if (st !== config.base) state.fstc[st] = 1;
    return { state, payout, freeDelta };
  }

  /** 计数和累计均来自上一把正式状态；新免费转重置本转奖金和连消层级。 */
  protected resolve(
    request: Request,
    previous: State,
    sid: string,
    balanceAfterDebit: number,
    random: RandomInt,
  ) {
    const st = previous.nst as Stage;
    const board = this.board(st, previous, random);
    const paid = st === config.base;
    const cascade = st === config.cascade || st === config.freeCascade;
    const counts = previous.fstc;
    const turn = paid ? 0 : (counts[4] ?? 0) + (counts[21] ?? 0) + (counts[22] ?? 0) + 1;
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
      const prior = st === config.free || st === config.freeCascade ? previous.fs : undefined;
      state.fs = {
        aw: (Math.round((prior?.aw ?? 0) * 100) + Math.round(freeDelta.aw * 100)) / 100,
        s: (prior?.s ?? 0) + freeDelta.s,
        ts: (prior?.ts ?? 0) + freeDelta.ts,
        nosa: freeDelta.nosa,
      };
    }
    state.nst = nextStage(st, payout > 0, state.fs?.s ?? 0);
    return { state, payout };
  }

  /** 只投影已结算响应及服务层毫秒时间戳，不再次判奖。 */
  genRecord(state: State, bt: number) {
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
