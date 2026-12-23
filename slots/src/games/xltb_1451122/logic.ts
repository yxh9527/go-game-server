import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import type { RoundGame } from "../../core/round";
import { DragonFeature, SlotCommonResponse as Spin, type GeniesWishesBetRequest as Request } from "../../proto/1451122";
import { config } from "./config";
import { drop, evaluate, hashResult, historyDetail, type Board } from "./utils";

// 整局服务只用首把和已展示把数生成事件。预生成时记录首次孵化的序号，不写入协议或逐把历史。
type State = Spin & { history?: { dragonAt?: number } };
export type Draw = "base" | "refill" | "water" | "fire" | "giant";

export class Logic extends BaseLogic<Request, State> implements RoundGame<Request, State> {
  /** 入场覆盖中心百搭，重连沿用已展示结果；当前钱包余额由服务以分传入。 */
  gameInfo(cents: number, previous?: State, currency = "PGC"): State {
    const bl = cents / 100;
    const current = previous ?? Spin.create({
      sid: "0", psid: "0", st: config.base, nst: config.base, pf: 2, wk: "0_C", wt: "C",
      cs: 0.3, ml: 2, bl, blb: bl, blab: bl, gwt: -1, ge: [1, 11],
      orl: [...config.initial.orl], rl: config.initial.rl.map((s, p) => p === 12 ? config.wild : s),
      swp: [...config.initial.swp],
    });
    return {
      ...current,
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {},
        cs: config.coinCents.map(c => c / 100), ml: [...config.levels], mxl: config.baseBet,
        wt: config.thresholds, maxwm: { Value: config.maxWinMultiplier },
      },
    };
  }

  /** 只有下一把需要重新付费时才结清，包括无奖的土龙移除和封顶两种边界。 */
  complete(state: Spin) {
    return state.nst === config.base;
  }

  /** 按已展示范围合并整局事件，首把历史不提前披露后续龙模式。 */
  events(first: State, count: number) {
    const at = first.history?.dragonAt;
    return at !== undefined && at < count ? [1, 3, 11] : first.ge;
  }

  /** 仅主旋转扣十倍单位注（分），所有续转锁定付费档位。 */
  protected stake({ cs, ml }: Request, previous: Spin) {
    if (!config.coinCents.some(c => cs === c / 100) || !config.levels.some(n => ml === n)) {
      throw new SpinError("INVALID_STAKE");
    }
    if (!this.complete(previous)) {
      if (previous.cs !== cs || previous.ml !== ml) throw new SpinError("FREE_STAKE_LOCKED");
      return 0;
    }
    return Math.round(cs * 100) * ml * config.baseBet;
  }

  /** 抽一枚新图案或火龙百搭落点。水龙两列使用不同高赔图案，巨龙逐种低赔图案抽转换值。 */
  protected genSymbol(kind: Draw, pos: number, random: RandomInt, exclude?: number): number {
    if (kind === "fire") return pos + random(5);
    if (kind === "water" || kind === "giant") {
      const symbol = 1 + random(exclude ? 3 : 4);
      return exclude && symbol >= exclude ? symbol + 1 : symbol;
    }
    const weights = config[kind === "base" ? "reels" : "refill"][Math.floor(pos / 5)];
    let draw = random(weights.reduce<number>((sum, w) => sum + w, 0));
    for (let i = 0; i < weights.length; i++) if ((draw -= weights[i]) < 0) return i + 1;
    throw new RangeError("INVALID_RANDOM");
  }

  /** 连消只补上次中奖或土龙移除留下的空格；初盘保留中心被覆盖前的图案。 */
  protected board(previous: Spin, random: RandomInt): Board {
    if (!this.complete(previous)) return drop(previous, p => this.genSymbol("refill", p, random));
    return { orl: Array.from({ length: 25 }, (_, p) => this.genSymbol("base", p, random)), cls: {} };
  }

  /** 在无奖原盘上依次孵化一条龙。土龙本把只标记移除；其余模式立即覆盖盘面，巨龙延续至局末。 */
  protected transform(state: Spin, stage: number, triggered: boolean, random: RandomInt) {
    const df = state.df!;
    df.ss = stage;
    df.idh = config.charge.map((_, i) => ({ Value: [i < stage, triggered && i + 1 === stage] }));
    if (triggered) state.ge[0] = 3;
    if (stage === 4) {
      if (triggered) state.swpb = state.swp;
      state.swp = [...config.giantSticky];
      state.rl = state.orl.slice();
      for (const p of state.swp) state.rl[p] = config.wild;
      for (let i = 0; i < 4; i++) df.ffcs.push(this.genSymbol("giant", i, random));
      for (let p = 0; p < 25; p++) {
        const symbol = state.rl[p];
        if (symbol < config.low) continue;
        df.ffcp.push(p);
        state.rl[p] = df.ffcs[symbol - config.low];
      }
    } else if (triggered && stage === 1) {
      for (let p = 0; p < 25; p++) if (state.rl[p] >= config.low) df.pr.push(p);
    } else if (triggered && stage === 2) {
      const left = this.genSymbol("water", 5, random);
      const right = this.genSymbol("water", 15, random, left);
      df.sfs = [left, right];
      state.rl = state.orl.slice();
      state.rl.fill(left, 5, 10).fill(right, 15, 20);
    } else if (triggered && stage === 3) {
      state.rl = state.orl.slice();
      for (const col of config.fireColumns) {
        const p = this.genSymbol("fire", col * 5, random);
        df.tfp.push(p);
        state.rl[p] = config.wild;
      }
    }
  }

  /** 对原盘判奖。只有无奖才检查阈值，ft 保存该时刻的排队快照，bpc 则持续记录实际去重格数。 */
  protected outcome(board: Board, unit: number, prior: DragonFeature | undefined, random: RandomInt) {
    const state = Object.assign(Spin.create(), board);
    state.ge = [1, 11];
    state.swp = [...config.sticky];
    state.rl = state.orl;
    if (!prior) {
      state.rl = state.orl.slice();
      state.rl[12] = config.wild;
    }
    const stage = prior?.ss ?? 0;
    const collected = prior?.bpc ?? 0;
    let raw = stage === 4 ? 0 : evaluate(state, unit);
    if (prior || raw) {
      const df = state.df = DragonFeature.create();
      const trigger = !raw && stage < 4 && collected >= config.charge[stage];
      const current = stage + Number(trigger);
      this.transform(state, current, trigger, random);
      if (stage === 4 || (trigger && current > 1)) raw = evaluate(state, unit);
      df.bpc = collected + state.wpl.length;
      df.ft = config.charge.map((threshold, i) => {
        if (current === 4) return i === 3 && raw > 0;
        if (trigger) return (current === 1 || i >= current) && collected >= threshold;
        return i >= stage && !!prior?.ft[i];
      });
    }
    return { state, raw };
  }

  /** 用整数分结算本把并应用整局封顶；累计与轮次由调用方从同一局的前驱传入。 */
  protected settle(state: Spin, request: Request, sid: string, psid: string, turn: number,
    streak: number, accumulated: number, balanceAfterDebit: number, raw: number) {
    const { cs, ml, pf, wk } = request;
    const bet = Math.round(cs * 100) * ml * config.baseBet;
    const debit = turn ? 0 : bet;
    const limit = bet * config.maxWinMultiplier;
    const payout = Math.min(raw, limit - accumulated);
    const imw = accumulated + payout === limit;
    const { mw, bw, mgw, smgw } = config.thresholds;
    const gwt = payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3 : payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
    const more = raw || state.df?.pr.length || (state.df?.ss === 3 && state.df.ft[3]);
    if (turn) state.fstc[config.cascade] = turn;
    Object.assign(state, {
      sid, psid, st: turn ? config.cascade : config.base, nst: more && !imw ? config.cascade : config.base,
      cs, ml, pf, wk, wt: "C", imw, gwt,
      blb: (balanceAfterDebit + debit) / 100, blab: balanceAfterDebit / 100, bl: (balanceAfterDebit + payout) / 100,
      tb: debit / 100, tbb: bet / 100, tw: payout / 100, np: (payout - debit) / 100,
      aw: (accumulated + payout) / 100, ctw: payout / 100, cwc: raw ? streak + 1 : 0, pcwc: debit && raw ? 1 : 0,
      hashr: hashResult(state, turn, bet, payout),
    } satisfies Partial<Spin>);
    return payout;
  }

  /** 由前驱和注入随机源生成一把；新付费局清空上局收集、累计和连赢状态。 */
  protected resolve(request: Request, previous: State, sid: string, balanceAfterDebit: number, random: RandomInt) {
    const paid = this.complete(previous);
    const turn = paid ? 0 : (previous.fstc[config.cascade] ?? 0) + 1;
    const unit = Math.round(request.cs * 100) * request.ml;
    const { state, raw } = this.outcome(this.board(previous, random), unit, paid ? undefined : previous.df, random);
    const payout = this.settle(state, request, sid, paid ? sid : previous.psid, turn, paid ? 0 : previous.cwc,
      paid ? 0 : Math.round(previous.aw * 100), balanceAfterDebit, raw);
    const history: State["history"] = paid ? {} : previous.history ?? {};
    if (state.ge[0] === 3) history.dragonAt ??= turn;
    return { state: Object.assign(state, { history }), payout };
  }

  /** 仅投影已结算的响应和服务提供的毫秒时间，内部整局事件索引不进入 gd。 */
  genRecord(state: State, bt: number) {
    const { history: _history, ...spin } = state;
    return { tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt, gd: historyDetail(spin) };
  }
}
