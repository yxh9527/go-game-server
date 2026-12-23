import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import type { RoundGame } from "../../core/round";
import { SlotCommonResponse as Spin, type WildBountyShownDownBetRequest as Request } from "../../proto/135";
import { config } from "./config";
import { assemble, evaluate, hashResult, historyDetail, roll, type Board } from "./utils";

// 整局预生成时共享首次触发免费玩法的把序，只供 events 使用，不写入协议和逐把历史。
export type State = Spin & { history?: { freeAt: number } };

export class Logic extends BaseLogic<Request, State> implements RoundGame<Request, State> {
  /** 初次入场使用静态盘面，重连只展示已发出的状态。余额入参单位为分。 */
  gameInfo(balance: number, previous?: State, currency = "PGC"): State {
    const bl = balance / 100;
    const current = previous ?? Spin.create({
      sid: "0", psid: "0", st: config.base, nst: config.base, wt: "C", wk: "0_C",
      cs: 0.3, ml: 2, gm: config.initial.gm, ngm: config.initial.ngm,
      rl: [...config.initial.rl], orl: [...config.initial.orl],
      gsb: [...config.initial.gsb], gs: [...config.initial.gs], bl,
    });
    return {
      ...current,
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {},
        cs: config.coinCents.map((value) => value / 100), ml: [...config.levels],
        mxl: config.lines, wt: config.thresholds, maxwm: { Value: config.maxWinMultiplier },
      },
    };
  }

  /** 最后一次免费旋转可能继续消除，以下一状态回到付费为结清条件。 */
  complete(state: State) {
    return state.nst === config.base;
  }

  /** 首把预占只展示首把事件，完整历史合并普通及已触发的免费事件。 */
  events(first: State, count: number) {
    const at = first.history?.freeAt;
    return at && at <= count ? [1, 2, 11] : first.ge;
  }

  /** 只接受常规投注。主旋转扣一次整数分，所有连消和免费旋转锁定原档。 */
  protected stake({ cs, ml, fb }: Request, previous: State) {
    const coin = config.coinCents.find((value) => value / 100 === cs);
    if (!coin || !config.levels.some((level) => level === ml) || fb !== 0) {
      throw new SpinError("INVALID_STAKE");
    }
    if (previous.nst === config.base) return coin * ml * config.lines;
    if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
    return 0;
  }

  /** 仅抽取当前轴需要的新符号和对应金框，回放时由子类提供相同输入。 */
  protected genSymbol(st: number, column: number, count: number, random: RandomInt) {
    return roll(st, column, count, random);
  }

  /** 重建整盘，连消沿用上把已转化的百搭与未消除符号。 */
  protected board(st: number, random: RandomInt, previous?: State) {
    const drop = st === config.cascade || st === config.freeCascade;
    return assemble((column, count) => this.genSymbol(st, column, count, random), drop ? previous : undefined);
  }

  /** 计算本盘派彩、单次旋转累计、整局累计及免费次数增量。所有金额运算以分为单位。 */
  protected outcome(
    { cs, ml, pf, wk }: Request, board: Board, sid: string, psid: string,
    balanceAfterDebit: number, st: number, gm: number, previous?: State,
  ) {
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.lines;
    const debit = st === config.base ? bet : 0;
    const free = st === config.free || st === config.freeCascade;
    const drop = st === config.cascade || st === config.freeCascade;
    const state: State = Object.assign(Spin.create(), board);
    const raw = evaluate(state, unit) * gm;
    const priorWin = Math.round((previous?.aw ?? 0) * 100);
    const limit = bet * config.maxWinMultiplier - priorWin;
    const payout = Math.min(raw, limit);
    const imw = raw >= limit;
    const { mw, bw, mgw, smgw } = config.thresholds;
    const gwt = payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3 : payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
    const fstc = { ...previous?.fstc };
    if (!debit) fstc[st] = (fstc[st] ?? 0) + 1;
    // 只有本次连消停止时才兑现夺宝，避免同一批夺宝被反复计数。
    const added = !raw && state.sc >= config.trigger
      ? config.freeSpins + (state.sc - config.trigger) * config.extraSpins : 0;
    const startMultiplier = free ? config.freeMultiplier : 1;
    const ngm = raw ? Math.min(gm * 2, config.maxMultiplier) : startMultiplier;
    const carry = drop && previous ? Math.round(previous.ssaw * 100) : 0;
    Object.assign(state, {
      sid, psid, st, pf, wk, wt: "C", cs, ml, gm, ngm, imw, gwt, fstc,
      aw: (priorWin + payout) / 100, ssaw: (carry + payout) / 100,
      tb: debit / 100, tbb: bet / 100, np: (payout - debit) / 100,
      tw: payout / 100, ctw: payout / 100,
      blb: (balanceAfterDebit + debit) / 100, blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100,
      cwc: payout ? (previous?.cwc ?? 0) + 1 : 0,
      pcwc: payout && debit ? 1 : 0,
    } satisfies Partial<Spin>);
    state.hashr = hashResult(state, bet, payout);
    const change = {
      s: added - Number(st === config.free), ts: added,
      as: free ? added : 0, aw: free ? payout / 100 : 0,
    };
    return { state, payout, change };
  }

  /** 封顶立即结清；否则先完成连消，再消费下一次免费旋转。 */
  protected advance(state: State, remaining: number) {
    const free = state.st === config.free || state.st === config.freeCascade;
    if (state.imw) state.nst = config.base;
    else if (state.wpl.length) state.nst = free ? config.freeCascade : config.cascade;
    else state.nst = remaining ? config.free : config.base;
    state.ge = [state.nst === config.free ? 2 : 1, 11];
  }

  /** 按前驱推进一次，主旋转重置累计与倍率。整局共享 psid，免费累计不含触发前的奖金。 */
  protected resolve(request: Request, previous: State, sid: string, balanceAfterDebit: number, random: RandomInt) {
    const st = previous.nst;
    const prior = st === config.base ? undefined : previous;
    const gm = st === config.base ? 1 : st === config.free ? config.freeMultiplier : previous.ngm;
    const board = this.board(st, random, prior);
    const { state, payout, change } = this.outcome(
      request, board, sid, prior?.psid ?? sid, balanceAfterDebit, st, gm, prior,
    );
    const fs = prior?.fs;
    if (fs) {
      state.fs = {
        s: fs.s + change.s, ts: fs.ts + change.ts, as: change.as,
        aw: (Math.round(fs.aw * 100) + payout) / 100,
      };
    } else if (change.ts) {
      state.fs = change;
    }
    this.advance(state, state.fs?.s ?? 0);
    if (!fs && (state.nst === config.cascade || state.nst === config.free)) {
      state.history = prior?.history ?? { freeAt: 0 };
      if (state.nst === config.free) state.history.freeAt = 1 + (state.fstc[config.cascade] ?? 0);
    }
    return { state, payout };
  }

  /** 将已经结算的响应和服务层毫秒时间戳映射为单把记录，不暴露整局预生成信息。 */
  genRecord({ history: _history, ...state }: State, bt: number) {
    return { tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt, gd: historyDetail(state) };
  }
}
