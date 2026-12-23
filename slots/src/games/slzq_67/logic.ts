import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import type { Plan, Turn } from "../../core/round";
import { SlotCommonResponse, type ShaolinSoccerBetRequest } from "../../proto/67";
import { config } from "./config";
import { evaluate, hashResult, isPlayer, rollBoard } from "./utils";

interface Candidate extends Plan<SlotCommonResponse> {
  choice?: {
    deadline: number;
    automatic: number;
    branches: Record<number, Turn<SlotCommonResponse>[]>;
  };
}

export class Logic extends BaseLogic<ShaolinSoccerBetRequest, SlotCommonResponse> {
  /** 入场给出初始盘面；重连保留最后已展示的状态，只更新配置中的钱包余额（入参为分）。 */
  gameInfo(balance: number, previous?: SlotCommonResponse, currency = "PGC") {
    const bl = balance / 100;
    const state = previous ?? SlotCommonResponse.create({
      sid: "0", psid: "0", st: config.base, nst: config.base, wt: "C", wk: "0_C",
      cs: 0.3, ml: 2, rl: [...config.initial], bl,
    });
    return {
      ...state,
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {},
        cs: config.coinCents.map((c) => c / 100), ml: [...config.levels],
        mxl: config.lines.length, wt: config.thresholds,
      },
    };
  }

  /** 选择和免费旋转都在同一付费局内，末把仍保留 fs。 */
  complete(state: SlotCommonResponse) {
    return state.nst === config.base;
  }

  /** 整局事件按编号排序，区别于单把转换时的展示顺序。 */
  events(first: SlotCommonResponse, count: number) {
    if (first.stp.length) return [1, 3, 11];
    if (first.nst === config.selection && count > 1) return [1, 2, 11];
    return first.ge;
  }

  /** 校验档位、前置阶段与球员选择；只有主转扣款，金额为分。 */
  protected stake({ cs, ml, ps }: ShaolinSoccerBetRequest, previous: SlotCommonResponse) {
    const coin = config.coinCents.find((c) => cs === c / 100);
    if (!coin || !config.levels.some((level) => ml === level)) throw new SpinError("INVALID_STAKE");
    if (previous.nst === config.selection ? !isPlayer(ps) : ps !== 0) {
      throw new SpinError("INVALID_PLAYER_SELECTION");
    }
    if (previous.nst === config.base) return coin * ml * config.lines.length;
    if (previous.nst !== config.selection && previous.nst !== config.free) {
      throw new SpinError("INVALID_SPIN_STATE");
    }
    if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
    return 0;
  }

  /** 生成一张 5×4 原盘；player 为零时使用普通卷轴。 */
  protected genSymbol(player: number, random: RandomInt) {
    return rollBoard(player, random);
  }

  /** 从上一把确定阶段和球员，选择步骤复用触发盘且不再判线。 */
  protected resolve(
    request: ShaolinSoccerBetRequest, previous: SlotCommonResponse, sid: string,
    balanceAfterDebit: number, random: RandomInt,
  ) {
    const st = previous.nst;
    const player = st === config.free ? previous.ss : request.ps;
    const symbols = st === config.selection ? previous.rl : this.genSymbol(player, random);
    const freeIndex = st === config.free ? (previous.fstc[config.free] ?? 0) + 1 : 0;
    return this.settle(request, sid, balanceAfterDebit, symbols, {
      st, player, freeIndex, psid: st === config.base ? sid : previous.psid,
      aw: st === config.base ? 0 : previous.aw, freeWin: previous.fs?.aw ?? 0,
      cwc: previous.cwc, pcwc: previous.pcwc,
    });
  }

  /** 根据原盘和本局进度计算单把派彩（分）、选择事件、免费累计与历史校验串。 */
  protected settle(
    request: ShaolinSoccerBetRequest, sid: string, balanceAfterDebit: number, symbols: number[],
    progress: {
      st: number; player: number; freeIndex: number; psid: string;
      aw: number; freeWin: number; cwc: number; pcwc: number;
    },
  ) {
    const { cs, ml, pf, wk } = request;
    const { st, player, freeIndex, psid, aw, freeWin, cwc, pcwc } = progress;
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.lines.length;
    const paid = st === config.base;
    const debit = paid ? bet : 0;
    const { state, payout } = evaluate(symbols, unit, st);
    let nst: number = config.base;
    if (paid) {
      // 第 2、3、4 轴各有一个夺宝。触发时尚未分配免费次数。
      let scatterReels = 0;
      for (let pos = 4; pos < 16; pos++) {
        if (symbols[pos] === config.scatter) scatterReels |= 1 << Math.floor(pos / 4);
      }
      if (scatterReels === 0b1110) nst = config.selection;
    } else {
      const ts = config.freeSpins[player - config.players[0]];
      state.ss = player;
      state.fstc[config.selection] = 1;
      if (freeIndex) state.fstc[config.free] = freeIndex;
      state.fs = {
        s: ts - freeIndex, ts, as: 0,
        aw: st === config.selection ? 0 : (Math.round(freeWin * 100) + payout) / 100,
      };
      if (state.fs.s > 0) nst = config.free;
    }
    const { mw, bw, mgw, smgw } = config.thresholds;
    const gwt = payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3 :
      payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
    Object.assign(state, {
      sid, psid, st, nst, cs, ml, pf, wk, wt: "C",
      blb: (balanceAfterDebit + debit) / 100, blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100, tb: debit / 100, tbb: bet / 100,
      tw: payout / 100, ctw: payout / 100, np: (payout - debit) / 100,
      aw: (Math.round(aw * 100) + payout) / 100,
      cwc: payout ? cwc + 1 : 0, pcwc: payout && paid ? pcwc + 1 : 0,
      ge: state.stp.length ? [3, 1, 11] : nst === config.selection ? [2, 11] : [1, 11],
      gwt, hashr: hashResult(state, paid ? 0 : freeIndex + 1, bet, payout),
    } satisfies Partial<SlotCommonResponse>);
    return { state, payout };
  }

  /** 付费受理前预生成所有可选路径，预占最大后续派彩（分），不提前展示任何分支。 */
  planRound(
    request: ShaolinSoccerBetRequest, previous: SlotCommonResponse, cents: number,
    now: number, sid: () => string, random: RandomInt,
  ): Candidate {
    const paid = this.accept(request, previous);
    if (!paid.debit) throw new SpinError("INVALID_PAID_SPIN");
    if (cents < paid.debit) throw new SpinError("INSUFFICIENT_BALANCE");
    const first = paid.draw(sid(), cents - paid.debit, random);
    const plan: Candidate = { debit: paid.debit, reserve: 0, spins: [{ ...first, bt: now }] };
    if (this.complete(first.state)) return plan;
    const branches: Record<number, Turn<SlotCommonResponse>[]> = {};
    for (const player of config.players) {
      const branch: Turn<SlotCommonResponse>[] = [];
      let prior = first.state;
      let amount = 0;
      while (!this.complete(prior)) {
        const ps = prior.nst === config.selection ? player : 0;
        const next = this.accept({ ...request, id: prior.sid, ps }, prior)
          .draw(sid(), Math.round(prior.bl * 100), random);
        branch.push({ ...next, bt: now });
        amount += next.payout;
        prior = next.state;
      }
      branches[player] = branch;
      plan.reserve = Math.max(plan.reserve, amount);
    }
    plan.choice = {
      branches, deadline: now + config.choiceMs,
      automatic: config.players[random(config.players.length)],
    };
    return plan;
  }

  /** 选取已预生成的路径；无选择到期才使用预抽球员。保留原预占供末把退差。 */
  choose(plan: Candidate, now: number, request?: ShaolinSoccerBetRequest): Plan<SlotCommonResponse> {
    const { choice, spins: [first], debit, reserve } = plan;
    if (!choice) throw new SpinError("INVALID_SPIN_STATE");
    if (request) this.accept(request, first.state);
    else if (now < choice.deadline) throw new SpinError("SELECTION_PENDING");
    // 客户端在倒计时结束时会提交已选项；超过截止时间才到达的请求不得改写自动选择。
    const manual = request && now <= choice.deadline;
    const [selection, ...free] = choice.branches[manual ? request.ps : choice.automatic];
    const state = manual ? selection.state : { ...selection.state, ias: true };
    const bt = manual ? now : choice.deadline;
    return { debit, reserve, spins: [first, { ...selection, state, bt }, ...free] };
  }

  /** 从已结算响应投影 BetHistory，空集合按历史口径写 null，时间为 Unix 毫秒。 */
  genRecord(state: SlotCommonResponse, bt: number) {
    const { wp, lw, stp, orl, fs, rwsp, fstc } = state;
    return {
      tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt,
      gd: {
        ...state,
        wp: state.tw ? Object.fromEntries(Object.entries(wp).map(([k, v]) => [k, v.Value])) : null,
        lw: state.tw ? lw : null, stp: stp.length ? stp : null, orl: orl.length ? orl : null,
        fs: fs ? { ...fs } : null, fstc: state.st === config.base ? null : fstc,
        rwsp: rwsp ? JSON.parse(rwsp) as Record<number, number> : null,
        pmt: null, ab: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
      },
    };
  }
}
