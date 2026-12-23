import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import type { SpeedWinnerBetRequest as Request } from "../../proto/127";
import { config } from "./config";
import { evaluate, hashResult, historyDetail, initialBoard, land, roll, vacancies, type State, type Tile } from "./utils";

/** 会话快照采用 JSON，按 protobuf 的 uint64 十进制形式保存，避免 bigint 序列化失败。 */
function snapshot(this: State) {
  return { ...this, wire124: this.wire124.toString() };
}

export class Logic extends BaseLogic<Request, State> {
  /** 首次进入展示无奖盘；重连只补充当前钱包和配置，不重新抽取图案。 */
  gameInfo(cents: number, previous?: State, currency = "PGC"): State {
    const bl = cents / 100;
    const state = previous ?? initialBoard();
    if (!previous) {
      Object.assign(state, {
        sid: "0", psid: "0", st: config.base, nst: config.base, wt: "C", wk: "0_C",
        cs: 0.3, ml: 2, bl, gwt: -1, ge: [1, 11],
      } satisfies Partial<State>);
    }
    const info: State = {
      ...state,
      wire124: BigInt(state.wire124),
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {}, mxl: config.baseBet,
        cs: config.coinCents.map((c) => c / 100), ml: [...config.levels], wt: config.thresholds,
      },
    };
    return Object.defineProperty(info, "toJSON", { value: snapshot });
  }

  /** 最后一次免费旋转仍须完成其全部消除。 */
  complete(state: State) {
    return state.nst === config.base;
  }

  /** 预占时仅展示首把；结清时还要包含主盘补落才触发的免费事件。 */
  events(first: State, count: number) {
    const freeAt = first.history?.freeAt;
    return freeAt !== undefined && count >= freeAt ? [1, 2, 11] : first.ge;
  }

  /** 仅主转按 20 注扣费（分）；续转和免费模式锁定开局档位，本玩法没有购买选项。 */
  protected stake({ cs, ml, fb }: Request, previous: State) {
    const coin = config.coinCents.find((c) => c / 100 === cs);
    if (!coin || !config.levels.some((level) => level === ml) || fb !== 0) {
      throw new SpinError("INVALID_STAKE");
    }
    const st = previous.nst;
    if (st === config.base) return coin * ml * config.baseBet;
    if (st !== config.cascade && st !== config.free && st !== config.freeCascade) {
      throw new SpinError("INVALID_SPIN_STATE");
    }
    if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
    return 0;
  }

  /** 生成七轴新图案，测试子类只替换这一随机来源。 */
  protected genSymbol(free: boolean, gaps: number[] | undefined, random: RandomInt): Tile[][] {
    return roll(free, gaps, random);
  }

  /** 展示等级按最终派彩相对基础投注的倍数划分，两个金额均为分。 */
  protected winType(payout: number, bet: number) {
    const { mw, bw, mgw, smgw } = config.thresholds;
    return payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3
      : payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
  }

  /** 用本次停轴和未消除图案判奖。累计消除奖以分计算，翻倍图案仅在停止消除时计入一次。 */
  protected outcome(request: Request, st: number, random: RandomInt, previous?: State) {
    const { cs, ml, pf, wk } = request;
    const free = st === config.free || st === config.freeCascade;
    const prior = st === config.cascade || st === config.freeCascade ? previous : undefined;
    const reels = this.genSymbol(free, prior && vacancies(prior), random);
    const state = land(reels, prior);
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.baseBet;
    const debit = st === config.base ? bet : 0;
    const win = evaluate(state, unit);
    const accumulated = Math.round((prior?.acw ?? 0) * 100) + win;
    // 触发免费模式的主转不将自身翻倍带入免费模式；之后每次免费旋转保留已收集的总数。
    let tgm = free && (previous?.st === config.free || previous?.st === config.freeCascade)
      ? previous.tgm : 0;
    if (!win) {
      for (const tile of state.md) tgm += tile.Value[1];
      for (const tile of state.tmd) tgm += tile.Value[1];
    }
    const payout = win ? 0 : accumulated * (tgm || 1);
    const award = !win && state.sc >= config.trigger
      ? config.freeSpins + (state.sc - config.trigger) * config.extra : 0;
    const used = st === config.free ? 1 : 0;
    const gwt = this.winType(payout, bet);
    const fstc = st === config.base ? {} : { ...previous?.fstc, [st]: (previous?.fstc[st] ?? 0) + 1 };
    Object.assign(state, {
      st, pf, wk, wt: "C", cs, ml, fstc, gwt, tgm, acw: accumulated / 100,
      ctw: (win || payout - accumulated) / 100, cwc: payout ? 1 : 0,
      tb: debit / 100, tbb: bet / 100, tw: payout / 100, np: (payout - debit) / 100,
      wire124: 1n,
    } satisfies Partial<State>);
    state.hashr = hashResult(state, bet, payout);
    return { state, free, win, award, used, debit, payout };
  }

  /** 连消优先于剩余免费旋转；逐把事件只在下一步为免费新盘时标记 2。 */
  protected nextState(state: State, free: boolean, win: number, hasFree: boolean) {
    state.nst = win ? (free ? config.freeCascade : config.cascade) : (hasFree ? config.free : config.base);
    state.ge = [state.nst === config.free ? 2 : 1, 11];
  }

  /** 推进整局和免费局两套累计金额；只有消除链结束的那一把才实际入账。 */
  protected resolve(request: Request, previous: State, sid: string, balanceAfterDebit: number, random: RandomInt) {
    const st = previous.nst;
    const { state, free, win, award, used, debit, payout } = this.outcome(request, st, random, previous);
    if (free) {
      const fs = previous.fs!;
      state.fs = {
        s: fs.s - used + award, ts: fs.ts + award, as: award,
        aw: (Math.round(fs.aw * 100) + payout) / 100,
      };
    } else if (award) {
      state.fs = { s: award, ts: award, as: 0, aw: 0 };
    }
    this.nextState(state, free, win, !!state.fs?.s);
    // 整局预生成时沿普通连消共享事件索引，供只接收首把和可见把数的 events 查询。
    if (st === config.base && win) state.history = {};
    if (st === config.cascade) {
      state.history = previous.history;
      if (award && state.history) state.history.freeAt = state.fstc[st] + 1;
    }
    if (st === config.base && award) state.history = { freeAt: 1 };
    state.sid = sid;
    state.psid = debit ? sid : previous.psid;
    state.aw = ((debit ? 0 : Math.round(previous.aw * 100)) + payout) / 100;
    state.blb = (balanceAfterDebit + debit) / 100;
    state.blab = balanceAfterDebit / 100;
    state.bl = (balanceAfterDebit + payout) / 100;
    Object.defineProperty(state, "toJSON", { value: snapshot });
    return { state, payout };
  }

  /** 使用已结算响应和服务端毫秒时间生成一把历史，金额为展示单位。 */
  genRecord(state: State, bt: number) {
    return { tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt, gd: historyDetail(state) };
  }
}
