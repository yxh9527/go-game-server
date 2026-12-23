import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse as Spin, type ProsperityFortuneTreeBetRequest as Request } from "../../proto/1312883";
import { config } from "./config";
import { advanceBonus, drop, evaluate, hashResult, historyDetail, pick, rollBonus } from "./utils";

export type Source = "base" | "refill" | "scatter" | "bonus";

export class Logic extends BaseLogic<Request, Spin> {
  /** 入场展示初盘，重连保留已经播放的盘面，钱包余额取服务层传入的整数分。 */
  gameInfo(cents: number, previous?: Spin, currency = "PGC"): Spin {
    const bl = cents / 100;
    const current = previous ?? Spin.create({
      sid: "0", psid: "0", st: config.base, nst: config.base, wt: "C", wk: "0_C",
      cs: 0.3, ml: 2, bl, rl: [...config.initial.rl], orl: [...config.initial.orl],
      gm: config.initial.gm, ge: [1, 11], gwt: -1,
    });
    return {
      ...current,
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {}, mxl: config.baseBet,
        cs: config.coinCents.map((c) => c / 100), ml: [...config.levels], wt: config.thresholds,
      },
    };
  }

  /** 连消及奖金旋转全部结束后才可开新局。 */
  complete(state: Spin) {
    return state.nst === config.base;
  }

  /** 主转和连消属于同一事件；连消后才进入奖金盘时需从末把确认阶段。 */
  events(first: Spin, count: number, last = first) {
    if (first.st === config.free) return first.ge;
    return count > 1 && (first.nst === config.free || last.st === config.free) ? [1, 2, 11] : first.ge;
  }

  /** 只收普通主转的 20 注。规则未开放购买奖金；连消和奖金盘均锁定原档位。 */
  protected stake({ cs, ml, fb }: Request, previous: Spin) {
    const coin = config.coinCents.find((c) => cs === c / 100);
    if (!coin || !config.levels.some((level) => ml === level) || fb !== 0) {
      throw new SpinError("INVALID_STAKE");
    }
    if (previous.nst === config.base) return coin * ml * config.baseBet;
    if (previous.nst !== config.cascade && previous.nst !== config.free) throw new SpinError("INVALID_SPIN_STATE");
    if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
    return 0;
  }

  /** 每次只抽一格原始图案；奖金盘返回带面值的符号编号，不含红包加成。 */
  protected genSymbol(source: Source, position: number, random: RandomInt) {
    if (source === "scatter") return pick(config.scatterFaces, random);
    if (source === "bonus") return pick(config.bonusFaces, random);
    const col = Math.floor(position / (config.rows + 1));
    return pick(source === "base" ? config.weights[col] : config.refill[col], random);
  }

  /** 先生成全部新格，再判奖和推进本把；奖金盘保留触发时的 gm，但只按累计点数派彩。 */
  protected resolve(request: Request, previous: Spin, sid: string, balanceAfterDebit: number, random: RandomInt) {
    const state = Spin.create();
    const st = state.st = previous.nst;
    const paid = st === config.base;
    const unit = Math.round(request.cs * 100) * request.ml;
    const bet = unit * config.baseBet;
    if (!paid) state.fstc = { ...previous.fstc, [st]: (previous.fstc[st] ?? 0) + 1 };
    const depth = state.fstc[config.cascade] ?? 0;
    state.gm = this.multiplier(depth);
    let payout: number;
    if (st === config.free) {
      const prior = previous.fs!;
      const { orl, bts } = rollBonus(prior.abts, (pos) => this.genSymbol("bonus", pos, random));
      state.orl = orl;
      payout = advanceBonus(state, prior, bts, bet);
    } else {
      if (paid) {
        for (let i = 0; i < config.reels * (config.rows + 1); i++) {
          state.rl.push(this.genSymbol("base", i, random));
        }
        state.orl = state.rl;
      } else {
        const board = drop(previous, (pos) => this.genSymbol("refill", pos, random));
        state.rl = board.rl;
        state.rns = board.rns;
      }
      payout = evaluate(state, unit, (pos) => this.genSymbol("scatter", pos, random)) * state.gm;
    }
    state.psid = paid ? sid : previous.psid;
    state.aw = ((paid ? 0 : Math.round(previous.aw * 100)) + payout) / 100;
    state.ssaw = st === config.free ? payout / 100 : state.aw;
    state.cwc = payout ? previous.cwc + 1 : 0;
    return this.finish(state, request, sid, balanceAfterDebit, bet, payout);
  }

  /** 连消超过第三次后仍以五倍结算，进入奖金盘时保持展示值。 */
  protected multiplier(depth: number) {
    return config.multipliers[Math.min(depth, config.multipliers.length - 1)];
  }

  /** 赢分等级按单把实际派彩相对原注判定，两个参数均为分。 */
  protected grade(payout: number, bet: number) {
    const { mw, bw, mgw, smgw } = config.thresholds;
    return payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3 : payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
  }

  /** 用本把已确定的整数分写入公共金额、等级和校验串，不读取前把盘面。 */
  private finish(state: Spin, request: Request, sid: string, balance: number, bet: number, payout: number) {
    const { cs, ml, pf, wk } = request;
    const debit = state.st === config.base ? bet : 0;
    const turn = (state.fstc[config.cascade] ?? 0) + (state.fstc[config.free] ?? 0);
    const gwt = this.grade(payout, bet);
    Object.assign(state, {
      sid, cs, ml, pf, wk, wt: "C", gwt,
      blb: (balance + debit) / 100, blab: balance / 100, bl: (balance + payout) / 100,
      tb: debit / 100, tbb: bet / 100, tw: payout / 100, ctw: payout / 100,
      np: (payout - debit) / 100, pcwc: debit && payout ? 1 : 0,
      ge: [state.st === config.free ? config.free : config.base, 11],
      hashr: hashResult(state, turn, bet, payout),
    } satisfies Partial<Spin>);
    return { state, payout };
  }

  /** 按下注时间生成逐把历史，不重新开奖或扣付。 */
  genRecord(state: Spin, bt: number) {
    return { tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt, gd: historyDetail(state) };
  }
}
