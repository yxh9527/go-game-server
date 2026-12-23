import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse as State, type WildBanditoBetRequest as Request } from "../../proto/104";
import { config, type Stage } from "./config";
import { drop, evaluate, freeAward, hashResult, historyDetail, nextStage, winTier } from "./utils";

export class Logic extends BaseLogic<Request, State> {
  /** 初次入场展示静态盘；重连保留已展示的结果，按权威余额（分）刷新钱包。 */
  gameInfo(cents: number, previous?: State, currency = "PGC"): State {
    const bl = cents / 100;
    const state = previous ?? State.create({
      sid: "0", psid: "0", st: config.base, nst: config.base, wt: "C", wk: "0_C",
      cs: 0.3, ml: 2, bl, gm: config.initial.gm, gwt: -1,
      rl: [...config.initial.rl], orl: [...config.initial.orl], sc: config.initial.sc,
      ssb: { ...config.initial.ssb }, ss: { ...config.initial.ss },
    });
    return {
      ...state,
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {},
        cs: config.coinCents.map((c) => c / 100), ml: [...config.levels],
        mxl: config.baseBet, wt: config.thresholds,
      },
    };
  }

  /** 免费次数耗尽仍可能继续连消，只有回到付费态才结清。 */
  complete(state: State) {
    return state.nst === config.base;
  }

  /** 直接触发免费时首把已是事件 2，连消后才触发则取首末阶段的并集。 */
  events(first: State, count: number, last = first) {
    return count > 1 && first.ge[0] !== last.ge[0] ? [1, 2, 11] : first.ge;
  }

  /** 仅接受普通投注档位；连消与免费期间锁定档位，不再扣款。返回整数分。 */
  protected stake({ cs, ml, ab, fb, sw, sfb }: Request, previous: State) {
    if (ab || fb || sw || sfb || !config.coinCents.some((c) => c / 100 === cs) ||
        !config.levels.some((n) => n === ml)) throw new SpinError("INVALID_STAKE");
    if (previous.nst !== config.base) {
      if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
      return 0;
    }
    return Math.round(cs * 100) * ml * config.baseBet;
  }

  /** 按阶段和轴抽取新符号及金框，同轴一次补入至多一个夺宝。百搭只由中奖金框产生。 */
  protected genSymbol(st: Stage, pos: number, allowScatter: boolean, random: RandomInt) {
    const col = Math.floor(pos / 5);
    const weights = config.reels[st][col];
    const start = allowScatter ? 0 : weights[0];
    const draw = start + random(weights[9] - start);
    let symbol = 1;
    while (draw >= weights[symbol - 1]) symbol++;
    const chance = config.gold[st][col - 1]?.[symbol - 2] ?? 0;
    return { symbol, gold: chance === 100 || (chance > 0 && random(100) < chance) };
  }

  /** 新转生成全部五轴，连消只补顶部空位；保留旧框编号后按列、行顺序给新框编号。 */
  protected board(st: Stage, previous: State, random: RandomInt) {
    const state = State.create();
    let last = st === config.cascade || st === config.freeCascade ? drop(previous, state) : 0;
    for (let col = 0; col < 5; col++) {
      const added = state.rs?.rns[col].Value;
      const count = added?.length ?? 5;
      let allowScatter = true;
      for (let row = 0; row < count; row++) {
        const pos = col * 5 + row;
        const { symbol, gold } = this.genSymbol(st, pos, allowScatter, random);
        state.orl[pos] = symbol;
        if (added) added[row] = symbol;
        if (symbol === config.scatter) allowScatter = false;
        if (gold) {
          state.ssb[++last] = pos;
          state.rs?.rnss[col].Value.push(row);
        }
      }
    }
    return state;
  }

  /** 先完成整盘，再判奖。普通连消和免费连消各自累计倍数，新免费转只重置单转奖金。 */
  protected resolve(request: Request, previous: State, sid: string, balanceAfterDebit: number, random: RandomInt) {
    const { cs, ml, pf, wk } = request;
    const st = previous.nst as Stage;
    const paid = st === config.base;
    const free = st === config.free || st === config.freeCascade;
    const state = this.board(st, previous, random);
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.baseBet;
    const debit = paid ? bet : 0;
    const raw = evaluate(state, unit);
    if (!paid) state.fstc = { ...previous.fstc, [st]: (previous.fstc[st] ?? 0) + 1 };
    state.gm = st === config.cascade ? previous.gm + 1 : 1;
    const multiplier = free ? previous.fs!.gm + Number(st === config.freeCascade) : state.gm;
    const payout = raw * multiplier;
    const nosa = freeAward(state);
    if (free || nosa) {
      const prior = free ? previous.fs : undefined;
      state.fs = {
        aw: (Math.round((prior?.aw ?? 0) * 100) + payout) / 100,
        gm: free ? multiplier : 1,
        s: (prior?.s ?? 0) - Number(st === config.free) + nosa,
        ts: (prior?.ts ?? 0) + nosa,
        nosa,
      };
    }
    const nst = nextStage(free, payout, state.fs?.s ?? 0);
    Object.assign(state, {
      sid, psid: paid ? sid : previous.psid, st, nst, cs, ml, pf, wk, wt: "C",
      blb: (balanceAfterDebit + debit) / 100,
      blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100,
      tb: debit / 100, tbb: bet / 100, np: (payout - debit) / 100,
      tw: payout / 100, ctw: payout / 100,
      aw: ((paid ? 0 : Math.round(previous.aw * 100)) + payout) / 100,
      ssaw: ((state.rs ? Math.round(previous.ssaw * 100) : 0) + payout) / 100,
      cwc: payout ? previous.cwc + 1 : 0,
      pcwc: paid && payout ? 1 : 0,
      ge: [state.fs ? 2 : 1, 11],
      gwt: winTier(payout, bet),
      hashr: hashResult(state, bet, payout),
    } satisfies Partial<State>);
    return { state, payout };
  }

  /** 由已结算的响应和服务层提供的毫秒时间生成逐把历史，不再开奖或计奖。 */
  genRecord(state: State, bt: number) {
    return { tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt, gd: historyDetail(state) };
  }
}
