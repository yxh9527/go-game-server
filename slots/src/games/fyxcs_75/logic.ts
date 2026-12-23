import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse as Spin, type GaneshaFortuneBetRequest as Bet } from "../../proto/75";
import { config } from "./config";
import { evaluate, hashResult, historyDetail, isCascade, rollBoard, type Board } from "./utils";

type InitialLists = Readonly<Record<number, readonly number[]>>;
type InitialBlocks = Readonly<Record<number, { readonly fp: number; readonly lp: number; readonly bt: number; readonly ls: number }>>;

/** 把配置里的坐标表转成协议列表并复制，初盘面不参与后续抽奖。 */
function int32Lists(source: InitialLists): Spin["esb"] {
  return Object.fromEntries(Object.entries(source).map(([id, value]) => [id, { Value: [...value] }])) as Spin["esb"];
}

/** 复制配置里的多格符号块，避免初盘面与后续结算共享对象。 */
function cloneBlocks(source: InitialBlocks): Spin["ebb"] {
  return Object.fromEntries(Object.entries(source).map(([id, block]) => [id, { ...block }])) as Spin["ebb"];
}

export class Logic extends BaseLogic<Bet, Spin> {
  /** 首次进入展示静态盘面，重连保留原局，钱包取服务层传入的分值。 */
  gameInfo(balance: number, previous?: Spin, currency = "PGC"): Spin {
    const bl = balance / 100;
    const current = previous ?? Spin.create({
      sid: "0", psid: "0", st: config.base, nst: config.base, bl,
      wt: "C", wk: "0_C", cs: 0.3, ml: 2,
      rl: [...config.initial.rl], orl: [...config.initial.orl],
      trl: [...config.initial.trl], torl: [...config.initial.torl],
      now: config.initial.now, nowpr: [...config.initial.nowpr],
      esb: int32Lists(config.initial.esb), ebb: cloneBlocks(config.initial.ebb),
      es: int32Lists(config.initial.es), eb: cloneBlocks(config.initial.eb),
      wml: config.initial.wml,
    });
    return {
      ...current,
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {},
        cs: config.coinCents.map((c) => c / 100), ml: [...config.levels],
        mxl: config.baseBet, wt: config.thresholds,
      },
    };
  }

  /** 免费次数耗尽后还要走完最后一条连消链。 */
  complete(state: Spin) {
    return state.nst === config.base;
  }

  /** 普通连消不增加免费事件。提供末把时也能识别补落夺宝触发的免费阶段。 */
  events(first: Spin, count: number, last?: Spin) {
    return count > 1 && (first.sc >= config.trigger || last?.fs) ? [1, 2, 11] : [1, 11];
  }

  /** 仅主转扣费，免费及两类连消都锁定原档位。当前规则没有购买免费旋转。 */
  protected stake({ cs, ml, fb }: Bet, previous: Spin) {
    if (fb !== 0 || !config.coinCents.some((c) => cs === c / 100) || !config.levels.some((n) => n === ml)) {
      throw new SpinError("INVALID_STAKE");
    }
    if (previous.nst === config.base) return Math.round(cs * 100) * ml * config.baseBet;
    if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
    return 0;
  }

  /** 唯一的随机盘面入口，先生成完整盘面再判奖。 */
  protected genSymbol(previous: Spin, random: RandomInt): Board {
    return rollBoard(previous, random);
  }

  /** 计算本把独立的赔付和状态变化量，连消结束才发放免费次数。 */
  protected outcome(request: Bet, board: Board, st: number, sid: string, psid: string, balanceAfterDebit: number) {
    const { cs, ml, pf, wk } = request;
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.baseBet;
    const debit = st === config.base ? bet : 0;
    const free = st === config.free || st === config.freeCascade;
    const state = Spin.create();
    const { scatter, payout } = evaluate(state, board, unit, free);
    const award = !payout && scatter >= config.trigger
      ? config.freeSpins + (free ? 0 : (scatter - config.trigger) * config.extraSpins) : 0;
    const { mw, bw, mgw, smgw } = config.thresholds;
    const gwt = payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3 : payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
    const tw = payout / 100;
    Object.assign(state, {
      sid, psid, st, pf, wk, wt: "C", cs, ml, gwt,
      sc: st === config.base ? scatter : 0,
      ge: [st === config.free ? 2 : 1, 11],
      blb: (balanceAfterDebit + debit) / 100,
      blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100,
      tb: debit / 100, tbb: bet / 100, tw, ctw: tw, np: (payout - debit) / 100,
      cwc: payout ? 1 : 0, pcwc: debit && payout ? 1 : 0,
      aw: tw, ssaw: tw,
    } satisfies Partial<Spin>);
    if (free) {
      state.fs = { s: award - (st === config.free ? 1 : 0), ts: award, as: award, lwa: 0, aw: tw };
    } else if (award) {
      state.fs = { s: award, ts: award, as: 0, lwa: 0, aw: 0 };
    }
    state.nst = payout ? (free ? config.freeCascade : config.cascade)
      : free || award ? config.free : config.base;
    return { state, payout, bet };
  }

  /** 累计整局、单转连消和免费阶段的奖金，所有加法以分进行。 */
  protected resolve(request: Bet, previous: Spin, sid: string, balanceAfterDebit: number, random: RandomInt) {
    const st = previous.nst;
    const paid = st === config.base;
    const board = this.genSymbol(previous, random);
    const { state, payout, bet } = this.outcome(request, board, st, sid, paid ? sid : previous.psid, balanceAfterDebit);
    if (!paid) {
      state.aw = (Math.round(previous.aw * 100) + payout) / 100;
      state.fstc = { ...previous.fstc, [st]: (previous.fstc[st] ?? 0) + 1 };
    }
    if (isCascade(st)) {
      state.ssaw = (Math.round(previous.ssaw * 100) + payout) / 100;
      if (payout) state.cwc += previous.cwc;
    }
    if (st === config.free || st === config.freeCascade) {
      const fs = state.fs!, prior = previous.fs!;
      fs.s += prior.s;
      fs.ts += prior.ts;
      fs.aw = (Math.round(prior.aw * 100) + payout) / 100;
      if (!payout && fs.s === 0) state.nst = config.base;
    }
    state.hashr = hashResult(state, bet, payout);
    return { state, payout };
  }

  /** 将已结算的响应转换为历史明细，时间由服务层按毫秒传入。 */
  genRecord(state: Spin, bt: number) {
    return { tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt, gd: historyDetail(state) };
  }
}
