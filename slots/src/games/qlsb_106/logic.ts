import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import type { RoundGame } from "../../core/round";
import { SlotCommonResponse, type MiddleReelStickyWildBetRequest as Request, type WaysOfQilinFreeSpin } from "../../proto/106";
import { config } from "./config";
import { evaluate, hashResult, historyPanel, refill, roll, type Board } from "./utils";

// 整局预生成时首把与后续连消共享事件位置，仅供服务端汇总，不能写进 gd。
export type State = SlotCommonResponse & { history?: { freeAt?: number } };

/** 按本把派彩和基础投注（分）划分展示等级。 */
export function grade(payout: number, bet: number) {
  const { mw, bw, mgw, smgw } = config.thresholds;
  return payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3
    : payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
}

/** 只有主游戏连消结束后才揭示夺宝面值。免费期间只在收尾时按个数加转。 */
function feature(state: SlotCommonResponse, board: Board, raw: number) {
  if (raw) return 0;
  if (state.st === config.free || state.st === config.freeCascade) return state.sc;
  if (state.sc < config.trigger) return 0;
  let spins: number = config.freeSpins, mi = 1;
  for (const [i, symbol] of state.orl.entries()) {
    if (symbol !== config.scatter) continue;
    const face = board.face(i);
    state.ssi[i] = face;
    if (face === 0) mi++;
    else spins += face;
  }
  state.fs = { m: 1, nm: 1, mi, lwa: 0, aw: 0, s: spins, ts: spins, as: 0 };
  return 0;
}

/** 按上把免费进度结算基础奖金（分），本轮连消不再消耗免费次数。 */
export function advanceFree(prior: WaysOfQilinFreeSpin, st: number, raw: number, added: number) {
  const m = prior.nm;
  const payout = raw * m;
  const fs: WaysOfQilinFreeSpin = {
    m, nm: raw ? m + prior.mi : m, mi: prior.mi,
    lwa: raw ? raw / 100 : prior.lwa,
    aw: (Math.round(prior.aw * 100) + payout) / 100,
    s: prior.s - Number(st === config.free) + added, ts: prior.ts + added, as: added,
  };
  return { fs, payout };
}

/** 有奖必先连消，最后一把免费旋转的加转也在连消结束时处理。 */
export function nextStage(st: number, raw: number, remaining: number) {
  if (!raw) return remaining ? config.free : config.base;
  return st === config.free || st === config.freeCascade ? config.freeCascade : config.cascade;
}

export class Logic extends BaseLogic<Request, State> implements RoundGame<Request, State> {
  /** 余额以分传入。重连保留已展示的结果，钱包快照由服务层刷新。 */
  gameInfo(balance: number, previous?: State, currency = "PGC"): State {
    const bl = balance / 100;
    let current = previous;
    if (!current) {
      const { state } = evaluate({ orl: [...config.initial], ebb: { ...config.initialBlocks } }, 0);
      current = { ...state, sid: "0", psid: "0", st: config.base, nst: config.base,
        pf: 2, wk: "0_C", wt: "C", cs: 0.3, ml: 2, bl, blb: bl, blab: bl, gwt: -1, ge: [1, 11] };
    }
    return {
      ...current,
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {},
        cs: config.coinCents.map(c => c / 100), ml: [...config.levels],
        mxl: config.baseBet, wt: config.thresholds,
      },
    };
  }

  /** 免费次数归零仍可能有未结束的连消，以下一状态为准。 */
  complete(state: State) {
    return state.nst === config.base;
  }

  /** 只在已展示的记录包含免费旋转时添加免费事件。 */
  events(first: State, count: number) {
    const at = first.history?.freeAt;
    return at !== undefined && count >= at ? [1, 2, 11] : first.ge;
  }

  /** 本游戏只接受常规投注，所有连消及免费旋转锁定原档，返回扣款分数。 */
  protected stake({ cs, ml, fb }: Request, previous: State) {
    if (fb !== 0 || !config.coinCents.some(c => cs === c / 100) || !config.levels.some(n => n === ml)) {
      throw new SpinError("INVALID_STAKE");
    }
    if (this.complete(previous)) return Math.round(cs * 100) * ml * config.baseBet;
    if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
    return 0;
  }

  /** 普通和免费旋转生成全盘，续转仅补前一把消除留下的空格并转换框内符号。 */
  protected genSymbol(previous: State, random: RandomInt): Board {
    return previous.nst === config.base || previous.nst === config.free
      ? roll(previous.nst === config.free, random) : refill(previous, random);
  }

  /** 根据盘面独立判奖并处理夺宝，缺少前驱的历史片段也能复用该步骤。 */
  protected outcome({ cs, ml, pf, wk }: Request, st: number, board: Board) {
    const unit = Math.round(cs * 100) * ml;
    const { state, raw } = evaluate(board, unit);
    const bet = unit * config.baseBet;
    const debit = st === config.base ? bet : 0;
    Object.assign(state, { st, cs, ml, pf, wk, wt: "C", tbb: bet / 100, tb: debit / 100,
      ge: [st === config.free ? 2 : 1, 11] } satisfies Partial<State>);
    const added = feature(state, board, raw);
    return { state: state as State, raw, added, bet, debit };
  }

  /** 在原档位下结算一把。连消沿用本次旋转累计，免费倍数在中奖后的下一把生效。 */
  protected resolve(request: Request, previous: State, sid: string, balanceAfterDebit: number, random: RandomInt) {
    const st = previous.nst;
    const paid = st === config.base;
    const free = st === config.free || st === config.freeCascade;
    const board = this.genSymbol(previous, random);
    const { state, raw, added, bet, debit } = this.outcome(request, st, board);
    if (!paid) state.fstc = { ...previous.fstc, [st]: (previous.fstc[st] ?? 0) + 1 };
    const turn = Object.values(state.fstc).reduce((n, v) => n + v, 0);
    state.history = paid ? {} : previous.history;
    if (state.fs && state.history) state.history.freeAt = turn + 2;
    let payout = raw;
    if (free) {
      const result = advanceFree(previous.fs!, st, raw, added);
      state.fs = result.fs;
      payout = result.payout;
    }
    const nst = nextStage(st, raw, state.fs?.s ?? 0);
    const tw = payout / 100;
    Object.assign(state, {
      sid, psid: paid ? sid : previous.psid, nst,
      aw: ((paid ? 0 : Math.round(previous.aw * 100)) + payout) / 100,
      ssaw: ((state.rs ? Math.round(previous.ssaw * 100) : 0) + payout) / 100,
      blb: (balanceAfterDebit + debit) / 100, blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100, tw, ctw: tw, np: (payout - debit) / 100,
      cwc: raw ? (state.rs?.rc ?? 0) + 1 : 0, pcwc: Number(paid && raw > 0),
      gwt: grade(payout, bet), hashr: hashResult(turn, state, bet, payout),
    } satisfies Partial<State>);
    return { state, payout };
  }

  /** 从已结算响应生成 BetHistory 明细，剔除服务内部的整局事件和入场配置。 */
  genRecord(state: State, bt: number) {
    const { history, ci, ...data } = state;
    return {
      tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt,
      gd: {
        ...data, ...historyPanel(state), fs: state.fs ?? null,
        ssi: Object.keys(state.ssi).length ? state.ssi : null,
        fstc: state.st === config.base ? null : state.fstc,
        ab: null, pmt: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
      },
    };
  }
}
