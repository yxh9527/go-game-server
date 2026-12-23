import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import type { Plan, Turn } from "../../core/round";
import { SlotGameInfoResponse as State, type DragonHatchBetRequest as Request } from "../../proto/84";
import { config } from "./config";
import { drop, evaluate, hashResult, lists, removalMask, roll } from "./utils";

interface Outcome {
  state: State;
  bet: number;
  payout: number;
  debit: number;
  award: number;
  used: number;
}

interface Candidate extends Plan<State> {
  choice?: {
    deadline: number;
    automatic: number;
    branches: Turn<State>[][];
  };
}

export class Logic extends BaseLogic<Request, State> {
  /** 入场展示初盘，重连仅更新钱包与配置，不消耗尚未展示的候选盘面。 */
  gameInfo(cents: number, previous?: State, currency = "PGC"): State {
    const bl = cents / 100;
    const current = previous ?? State.create({
      sid: "0", psid: "0", st: config.base, nst: config.base, cs: 0.3, ml: 2,
      wt: "C", wk: "0_C", bl, rl: [...config.initial.rl], cbf: { ...config.initial.cbf }, gwt: -1,
    });
    return {
      ...current,
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {}, mxl: config.lines.length,
        cs: config.coinCents.map((c) => c / 100), ml: [...config.levels], wt: config.thresholds,
      },
    };
  }

  /** 最后一次免费旋转也必须完成所有消除，才能结清整局。 */
  complete(state: State) {
    return state.nst === config.base;
  }

  /** 夺宝可能在后续消除才触发，此时整局事件需要末把的阶段计数。 */
  events(first: State, count: number, last = first) {
    const main = first.st === config.base || first.st === config.cascade;
    const triggered = first.nst === config.selection || last.nst === config.selection ||
      (count > 1 && last.fstc[config.selection]);
    return main && triggered ? [1, 2, 11] : [1, 11];
  }

  /** 仅主转扣分。消除、选项及免费旋转均锁定本局档位。 */
  protected stake({ cs, ml, pft }: Request, previous: State) {
    const coin = config.coinCents.find((c) => cs === c / 100);
    if (!coin || !config.levels.some((level) => ml === level)) throw new SpinError("INVALID_STAKE");
    const st = previous.nst;
    if (st === config.selection ? !Number.isInteger(pft) || !config.options[pft] : pft !== 0) {
      throw new SpinError("INVALID_SELECTION");
    }
    if (st === config.base) return coin * ml * config.lines.length;
    if (st !== config.cascade && st !== config.selection && st !== config.free && st !== config.freeCascade) {
      throw new SpinError("INVALID_SPIN_STATE");
    }
    if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
    return 0;
  }

  /** 仅生成新符号。续转时未消除的位置由正式落盘逻辑从上一把恢复。 */
  protected genSymbol(free: boolean, removed: number, random: RandomInt) {
    return roll(free, removed, random);
  }

  /** 单盘计算与前序累计分离，返回本把派彩（分）及免费次数的增减。 */
  protected outcome(request: Request, st: number, ft: number, depth: number, rl: number[]): Outcome {
    const free = st === config.free || st === config.freeCascade;
    const option = config.options[ft];
    const multipliers = free ? option.multipliers : config.options[0].multipliers;
    const m = multipliers[Math.min(depth, multipliers.length - 1)];
    const unit = Math.round(request.cs * 100) * request.ml;
    const { wp, lw, sc, payout, bet, gwt, rwsp } = evaluate(rl, unit, m);
    const choice = st === config.selection;
    // 只在消除结束时结算夺宝，避免同一组符号反复加转。
    const triggered = !payout && sc >= config.trigger;
    const award = triggered && (choice || free) ? option.spins + (sc - config.trigger) * option.extra : 0;
    const used = st === config.free ? 1 : 0;
    const debit = st === config.base ? bet : 0;
    const state = State.create();
    Object.assign(state, {
      st, cs: request.cs, ml: request.ml, pf: request.pf, wk: request.wk, wt: "C",
      rl, orl: choice ? [] : rl, wp, lw, rwsp, cbf: { m, sc }, gwt,
      tb: debit / 100, tbb: bet / 100, tw: payout / 100, ctw: payout / 100,
      np: (payout - debit) / 100, cwc: payout ? depth + 1 : 0,
      pcwc: debit && payout ? 1 : 0,
      ge: triggered && !free && !choice ? [2, 11] : [1, 11],
    } satisfies Partial<State>);
    if (choice) state.fs = { ft, s: award, ts: award, as: 0, aw: 0 };
    if (payout) state.nst = free ? config.freeCascade : config.cascade;
    else if (choice || free) state.nst = config.free;
    else state.nst = triggered ? config.selection : config.base;
    return { state, bet, payout, debit, award, used };
  }

  /** 以分为单位结算当把钱包，校验串的序号取局内已执行的续转总数。 */
  protected finish(result: Outcome, sid: string, psid: string, balanceAfterDebit: number) {
    const { state, bet, debit, payout } = result;
    let turn = 0;
    for (const key in state.fstc) turn += state.fstc[key];
    state.sid = sid;
    state.psid = psid;
    state.blb = (balanceAfterDebit + debit) / 100;
    state.blab = balanceAfterDebit / 100;
    state.bl = (balanceAfterDebit + payout) / 100;
    state.hashr = hashResult(state.rl, state.wp, turn, bet, payout);
    return { state, payout };
  }

  /** 先完成落盘，再判线和推进状态。选择沿用已无中奖线的触发盘，不抽符号。 */
  protected resolve(request: Request, previous: State, sid: string, balanceAfterDebit: number, random: RandomInt) {
    const st = previous.nst;
    const paid = st === config.base;
    const choice = st === config.selection;
    const free = st === config.free || st === config.freeCascade;
    const cascade = st === config.cascade || st === config.freeCascade;
    const ft = free ? previous.fs!.ft : request.pft;
    const removed = cascade ? removalMask(previous.wp) : 0;
    const rl = choice ? previous.rl : this.genSymbol(free, removed, random);
    const rns = cascade ? drop(previous.rl, rl, removed) : {};
    const depth = choice ? previous.fstc[config.cascade] ?? 0 : cascade ? previous.cwc : 0;
    const result = this.outcome(request, st, ft, depth, rl);
    const { state, payout, award, used } = result;
    state.rns = rns;
    if (!paid) {
      state.fstc = { ...previous.fstc, [st]: (previous.fstc[st] ?? 0) + 1 };
    }
    if (free) {
      const fs = previous.fs!;
      state.fs = {
        ft, s: fs.s - used + award, ts: fs.ts + award, as: award,
        aw: (Math.round(fs.aw * 100) + payout) / 100,
      };
      if (!payout && !state.fs.s) state.nst = config.base;
    }
    state.aw = ((paid ? 0 : Math.round(previous.aw * 100)) + payout) / 100;
    state.ssaw = ((cascade ? Math.round(previous.ssaw * 100) : 0) + payout) / 100;
    return this.finish(result, sid, paid ? sid : previous.psid, balanceAfterDebit);
  }

  /** 预生成公共消除链及三条互斥分支。只预占公共续转加最高分支派彩，单位为分。 */
  planRound(request: Request, previous: State, cents: number, now: number, sid: () => string, random: RandomInt): Candidate {
    const paid = this.accept(request, previous);
    if (!paid.debit) throw new SpinError("INVALID_PAID_SPIN");
    if (cents < paid.debit) throw new SpinError("INSUFFICIENT_BALANCE");
    const first = paid.draw(sid(), cents - paid.debit, random);
    const plan: Candidate = { spins: [{ ...first, bt: now }], debit: paid.debit, reserve: 0 };
    const advance = (prior: State, pft: number, turns: Turn<State>[]) => {
      if (plan.spins.length + (turns === plan.spins ? 0 : turns.length) >= 2048) {
        throw new SpinError("ROUND_TOO_LONG");
      }
      const accepted = this.accept({ ...request, id: prior.sid, pft }, prior);
      if (accepted.debit) throw new SpinError("INVALID_FREE_SPIN");
      const next = accepted.draw(sid(), Math.round(prior.bl * 100), random);
      turns.push({ ...next, bt: now });
      return next;
    };
    let prior = first.state;
    while (prior.nst === config.cascade) {
      const next = advance(prior, 0, plan.spins);
      plan.reserve += next.payout;
      prior = next.state;
    }
    if (this.complete(prior)) return plan;
    let highest = 0;
    const branches = config.options.map((_, index) => {
      const turns: Turn<State>[] = [];
      let state = prior, amount = 0;
      while (!this.complete(state)) {
        const next = advance(state, state.nst === config.selection ? index : 0, turns);
        amount += next.payout;
        state = next.state;
      }
      highest = Math.max(highest, amount);
      return turns;
    });
    plan.reserve += highest;
    plan.choice = { branches, deadline: now + config.choiceMs, automatic: random(branches.length) };
    return plan;
  }

  /** 手动或到期选定已生成的路径，保留原预占以便结清时退差，不再抽奖。 */
  choose(plan: Candidate, now: number, request?: Request): Plan<State> {
    const { choice, spins, debit, reserve } = plan;
    if (!choice) throw new SpinError("INVALID_SPIN_STATE");
    if (request) this.accept(request, spins[spins.length - 1].state);
    else if (now < choice.deadline) throw new SpinError("SELECTION_PENDING");
    const index = request && now < choice.deadline ? request.pft : choice.automatic;
    const bt = Math.min(now, choice.deadline);
    const selected = spins.slice();
    for (const turn of choice.branches[index]) selected.push({ ...turn, bt });
    return { debit, reserve, spins: selected };
  }

  /** 按 BetHistory 的空值与列表格式投影已结算盘面，bt 由服务层以毫秒传入。 */
  genRecord(state: State, bt: number) {
    const { wp, lw, rns, orl, fs, fstc, rwsp } = state;
    return {
      tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt,
      gd: {
        ...state, wp: lists(wp), lw: state.tw ? lw : null, rns: lists(rns),
        orl: orl.length ? orl : null, fs: fs ? { ...fs } : null,
        fstc: state.st === config.base ? null : fstc,
        rwsp: rwsp ? JSON.parse(rwsp) as Record<number, number> : null,
        ab: null, pmt: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
      },
    };
  }
}
