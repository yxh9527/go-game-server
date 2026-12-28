import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import { paidPlan, type Choice, type Plan, type Turn } from "../../core/round";
import {
  GeniesWishesBetRequest,
  SlotCommonResponse,
  type GeniesWishesFreeSpin,
} from "../../proto/85";
import { config } from "./config";
import { evaluate, historyDetail, rollBoard } from "./utils";

export class Logic extends BaseLogic<GeniesWishesBetRequest, SlotCommonResponse> {
  /** 模式号参与同一路径下普通旋转和选择的幂等校验。 */
  choiceValue(request: GeniesWishesBetRequest) {
    return request.uft;
  }

  /** 付费前锁定主转以及可能触发的三条完整候选路径。 */
  planRound(
    request: GeniesWishesBetRequest, previous: SlotCommonResponse, cents: number,
    now: number, sid: () => string, random: RandomInt,
  ): Plan<SlotCommonResponse> {
    const plan = paidPlan(this, request, previous, cents, now, sid, random);
    const first = plan.spins[0].state;
    if (!this.complete(first)) {
      const { reserve, ...choice } = this.prepareChoices(first, now, sid, random);
      plan.reserve = reserve;
      plan.choice = choice;
    }
    return plan;
  }

  /** 将唯一选中的分支接到主旋转后，保留最高预占供结清时退差。 */
  choose(plan: Plan<SlotCommonResponse>, now: number, request?: GeniesWishesBetRequest): Plan<SlotCommonResponse> {
    const { choice, spins: [first], debit, reserve } = plan;
    if (!choice) throw new SpinError("INVALID_SPIN_STATE");
    const branch = this.selectChoice(first.state, { ...choice, reserve }, now, request);
    return { debit, reserve, spins: [first, ...branch.spins] };
  }

  /** 入场下发档位，重连保留已展示的交易和选择阶段，余额以服务层的分为准。 */
  gameInfo(balance: number, previous?: SlotCommonResponse, currency = "PGC"): SlotCommonResponse {
    const bl = balance / 100;
    const current =
      previous ??
      SlotCommonResponse.create({
        sid: "0",
        psid: "0",
        st: config.base,
        nst: config.base,
        wk: "0_C",
        wt: "C",
        cs: 0.3,
        ml: 2,
        rl: [...config.initial],
        orl: [...config.initial],
        bl,
        twf: { swc: [], wm: 0 },
        ge: [1, 11],
        gwt: -1,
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

  /** 选择和免费旋转都属于未完结状态。 */
  complete(state: SlotCommonResponse) {
    return state.nst === config.base;
  }

  /** 触发免费模式的整局合并主局和免费事件，许愿百搭保留自己的事件号。 */
  events(first: SlotCommonResponse, count: number) {
    return count > 1 && first.nst === config.selection ? [1, 2, 11] : first.ge;
  }

  /** 校验档位和选择，只有主旋转返回非零扣款（分）。 */
  protected stake({ cs, ml, uft }: GeniesWishesBetRequest, previous: SlotCommonResponse) {
    if (!config.coinCents.some((c) => c / 100 === cs) || !config.levels.some((n) => n === ml)) {
      throw new SpinError("INVALID_STAKE");
    }
    if (previous.nst === config.selection) {
      if (!Number.isInteger(uft) || uft < 0 || uft >= config.freeSpins.length)
        throw new SpinError("INVALID_CHOICE");
    } else if (uft !== 0) {
      throw new SpinError("INVALID_CHOICE");
    }
    if (previous.nst === config.base) return Math.round(cs * 100) * ml * config.baseBet;
    if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
    return 0;
  }

  /** 生成停轴符号，移动百搭的覆盖由状态推进统一处理，回放不绕过该步骤。 */
  protected genSymbol(ft: number | undefined, random: RandomInt) {
    return rollBoard(ft, random);
  }

  /** 按玩家选择初始化免费次数，递增模式选择当把的倍率为零。 */
  protected startFeature(ft: number): GeniesWishesFreeSpin {
    const spins = config.freeSpins[ft];
    return {
      ft,
      s: spins,
      ts: spins,
      as: 0,
      aw: 0,
      swp: [],
      nswp: [],
      m: ft === config.increasing ? { Value: 0 } : undefined,
    };
  }

  /** 处理当前免费盘的移动、加转和递增倍数，swp 存下一把将覆盖的位置。 */
  private advance(previous: GeniesWishesFreeSpin, rl: number[]) {
    const fs: GeniesWishesFreeSpin = { ...previous, swp: [], nswp: [], as: 0 };
    if (fs.m)
      fs.m = { Value: Math.min(config.multiplierLimit, fs.m.Value + config.multiplierStep) };
    if (fs.ft === config.moving) {
      for (const pos of previous.swp) rl[pos] = config.wild;
      for (let i = 0; i < rl.length; i++) {
        if (rl[i] !== config.wild) continue;
        if (!previous.swp.includes(i)) fs.nswp.push(i);
        if (i >= 3) fs.swp.push(i - 3);
      }
    }
    return fs;
  }

  /** 依次生成盘面、结算，再推进整局金额和免费次数。选择把沿用触发盘且不重复派奖。 */
  protected resolve(
    request: GeniesWishesBetRequest,
    previous: SlotCommonResponse,
    sid: string,
    balanceAfterDebit: number,
    random: RandomInt,
  ) {
    const st = previous.nst;
    if (st === config.free) {
      return this.drawFree(
        request,
        previous.fs!,
        previous.psid,
        sid,
        balanceAfterDebit,
        random,
        previous,
      );
    }
    const state = SlotCommonResponse.create();
    state.st = st;
    if (st === config.selection) {
      state.rl = previous.rl;
      state.fs = this.startFeature(request.uft);
    } else {
      state.rl = this.genSymbol(undefined, random);
    }
    return this.settle(state, request, previous.psid, sid, balanceAfterDebit, previous);
  }

  /** 从所选模式推进一把免费旋转。累计值以传入的前序交易为基准。 */
  protected drawFree(
    request: GeniesWishesBetRequest,
    feature: GeniesWishesFreeSpin,
    psid: string,
    sid: string,
    balance: number,
    random: RandomInt,
    previous?: SlotCommonResponse,
  ) {
    const state = SlotCommonResponse.create();
    state.st = config.free;
    state.rl = this.genSymbol(feature.ft, random);
    state.fs = this.advance(feature, state.rl);
    return this.settle(state, request, psid, sid, balance, previous);
  }

  /** 用分计算派彩、扣款和累计余额，只有协议展示值转换为元。 */
  private settle(
    state: SlotCommonResponse,
    request: GeniesWishesBetRequest,
    psid: string,
    sid: string,
    balanceAfterDebit: number,
    previous?: SlotCommonResponse,
  ) {
    const st = state.st;
    const paid = st === config.base;
    const turn = st === config.free ? (previous?.fstc[st] ?? 0) + 1 : 0;
    const { cs, ml, pf, wk } = request;
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.baseBet;
    const debit = paid ? bet : 0;
    const payout = evaluate(state, unit, paid ? 0 : turn + 1);
    if (st === config.free) {
      const fs = state.fs!;
      fs.as = state.sc;
      fs.ts += fs.as;
      fs.s += fs.as - 1;
      fs.aw = (Math.round(fs.aw * 100) + payout) / 100;
    }
    const triggered = paid && state.sc >= config.trigger;
    const nst = triggered ? config.selection : state.fs?.s ? config.free : config.base;
    Object.assign(state, {
      sid,
      psid: paid ? sid : psid,
      nst,
      pf,
      wk,
      wt: "C",
      cs,
      ml,
      aw: ((paid ? 0 : Math.round((previous?.aw ?? 0) * 100)) + payout) / 100,
      blb: (balanceAfterDebit + debit) / 100,
      blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100,
      tb: debit / 100,
      tbb: bet / 100,
      tw: payout / 100,
      ctw: payout / 100,
      np: (payout - debit) / 100,
      ge: [triggered ? 2 : state.twf!.swc.length ? 3 : 1, 11],
      cwc: payout ? (previous?.cwc ?? 0) + 1 : 0,
      pcwc: paid && payout ? (previous?.pcwc ?? 0) + 1 : 0,
      fstc: paid ? {} : turn ? { 3: 1, 21: turn } : { 3: 1 },
    } satisfies Partial<SlotCommonResponse>);
    return { state, payout };
  }

  /** 在主局扣款前预生成三条续转路径。服务层持久化所有候选，按最大奖金预占（分）。 */
  prepareChoices(
    first: SlotCommonResponse,
    now: number,
    sid: () => string,
    random: RandomInt,
  ) {
    if (first.nst !== config.selection) throw new SpinError("INVALID_CHOICE");
    const branches = config.freeSpins.map((_, uft) => {
      const spins: Turn<SlotCommonResponse>[] = [];
      let prior = first,
        payout = 0;
      do {
        if (spins.length >= 2047) throw new SpinError("ROUND_TOO_LONG");
        const request = GeniesWishesBetRequest.create({
          cs: first.cs,
          ml: first.ml,
          pf: first.pf,
          wk: first.wk,
          id: prior.sid,
          uft: prior === first ? uft : 0,
        });
        const next = this.accept(request, prior).draw(sid(), Math.round(prior.bl * 100), random);
        spins.push({ ...next, bt: now });
        payout += next.payout;
        prior = next.state;
      } while (!this.complete(prior));
      return { spins, payout };
    });
    return {
      branches,
      reserve: Math.max(...branches.map((b) => b.payout)),
      deadline: now + config.choiceTimeoutMs,
      automatic: random(branches.length),
    };
  }

  /** 服务层持锁调用。超时采用预抽的选项，返回选中分支及应释放的预占差额（分）。 */
  selectChoice(
    first: SlotCommonResponse,
    choices: Choice<SlotCommonResponse> & { reserve: number },
    now: number,
    request?: GeniesWishesBetRequest,
  ) {
    if (request) this.accept(request, first);
    const index = now >= choices.deadline ? choices.automatic : request?.uft;
    if (index === undefined) throw new SpinError("CHOICE_PENDING");
    const branch = choices.branches[index];
    if (branch.spins[0].state.psid !== first.sid) throw new SpinError("STALE_SPIN");
    return { ...branch, refund: choices.reserve - branch.payout };
  }

  /** 将结算后的协议响应映射为逐把历史，毫秒时间由服务层提供。 */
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
