import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse, type TreasuresAztecBetRequest } from "../../proto/87";
import { config } from "./config";
import {
  evaluate, freeAward, hashResult, layout, nextMultiplier, nextStage,
  panelDetail, refill, rollBoard, winTier, type Board,
} from "./utils";

// 整局服务只把首把传给 events。主局连消共用一份局级事件摘要，随候选持久化，不进入协议和逐把历史。
type Spin = SlotCommonResponse & { roundEvents?: { free: boolean } };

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

export class Logic extends BaseLogic<TreasuresAztecBetRequest, Spin> {
  /** 构造入场盘或恢复上一把，钱包余额以服务层本次查询的分值为准。 */
  gameInfo(balance: number, previous?: Spin, currency = "PGC"): Spin {
    const bl = balance / 100;
    const state = previous ?? SlotCommonResponse.create({
      sid: "0", psid: "0", st: config.base, nst: config.base, wt: "C", wk: "0_C",
      cs: 0.3, ml: 2, bl, gml: config.initial.gml, ngml: config.initial.ngml, gwt: -1, ge: [1, 11],
      rl: [...config.initial.rl], orl: [...config.initial.orl],
      trl: [...config.initial.trl], torl: [...config.initial.torl],
      now: config.initial.now, nowpr: [...config.initial.nowpr],
      esb: int32Lists(config.initial.esb), ebb: cloneBlocks(config.initial.ebb),
      es: int32Lists(config.initial.es), eb: cloneBlocks(config.initial.eb),
    });
    return {
      ...state,
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {},
        cs: config.coinCents.map(c => c / 100), ml: [...config.levels],
        mxl: config.lines, wt: config.thresholds,
      },
    };
  }

  /** 免费次数为零时仍可能有连消，回到付费状态才结清。 */
  complete(state: Spin) {
    return state.nst === config.base;
  }

  /** 历史事件按是否进入免费模式区分，不能把普通连消当作免费局。 */
  events(first: Spin, count: number) {
    return first.fs || (count > 1 && first.roundEvents?.free) ? [1, 2, 11] : [1, 11];
  }

  /** 校验投注，所有连消和免费局均锁定档位；未开通购买功能。金额单位为分。 */
  protected stake({ cs, ml, fb }: TreasuresAztecBetRequest, previous: Spin) {
    if (fb !== 0 || !config.coinCents.some(c => c / 100 === cs) || !config.levels.some(n => n === ml)) {
      throw new SpinError("INVALID_STAKE");
    }
    if (this.complete(previous)) return Math.round(cs * 100) * ml * config.lines;
    if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
    return 0;
  }

  /** 新旋转生成整盘；连消只补空位、变换受保护的图案。 */
  protected genSymbol(previous: Spin, random: RandomInt): Board {
    const st = previous.nst;
    if (st === config.drop || st === config.freeDrop) return refill(previous, random);
    return rollBoard(st === config.free, random);
  }

  /** 先固定主盘与附加轴，再按整数分计算倍率前的奖金，缺页回放也走同一个入口。 */
  protected outcome(board: Board, unit: number) {
    const state: Spin = SlotCommonResponse.create();
    layout(state, board);
    const baseWin = evaluate(state, unit);
    return { state, baseWin };
  }

  /** 推进一把。连消结束才检查夺宝；免费倍率跨免费旋转保留，单次旋转累计奖在换盘时归零。 */
  protected resolve(
    request: TreasuresAztecBetRequest,
    previous: Spin,
    sid: string,
    balanceAfterDebit: number,
    random: RandomInt,
  ) {
    const { cs, ml, pf, wk } = request;
    const st = previous.nst;
    const paid = st === config.base;
    const free = st === config.free || st === config.freeDrop;
    const cascade = st === config.drop || st === config.freeDrop;
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.lines;
    const debit = paid ? bet : 0;
    const { state, baseWin } = this.outcome(this.genSymbol(previous, random), unit);
    const gml = cascade ? previous.gml + (free ? config.freeStep : 1) : free ? previous.ngml : 1;
    const payout = baseWin * gml;
    const award = freeAward(state.sc, payout > 0);
    if (free) {
      const fs = previous.fs!;
      state.fs = {
        s: fs.s - (cascade ? 0 : 1) + award,
        ts: fs.ts + award,
        as: award,
        lwa: 0,
        aw: (Math.round(fs.aw * 100) + payout) / 100,
      };
    } else {
      if (paid && payout) state.roundEvents = { free: false };
      if (cascade) state.roundEvents = previous.roundEvents;
      if (award) {
        state.fs = { s: award, ts: award, as: 0, lwa: 0, aw: 0 };
        if (state.roundEvents) state.roundEvents.free = true;
      }
    }
    const nst = nextStage(free, payout > 0, state.fs?.s ?? 0);
    const ngml = nextMultiplier(nst, free, gml);
    if (!paid) state.fstc = { ...previous.fstc, [st]: (previous.fstc[st] ?? 0) + 1 };
    Object.assign(state, {
      sid, psid: paid ? sid : previous.psid, st, nst, pf, wk, wt: "C", cs, ml, gml, ngml,
      ge: [nst === config.free ? 2 : 1, 11],
      cwc: payout ? (cascade ? previous.cwc + 1 : 1) : 0,
      pcwc: paid && payout ? 1 : 0,
      gwt: winTier(payout, bet),
      ssaw: ((cascade ? Math.round(previous.ssaw * 100) : 0) + payout) / 100,
      aw: ((paid ? 0 : Math.round(previous.aw * 100)) + payout) / 100,
      blb: (balanceAfterDebit + debit) / 100,
      blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100,
      tb: debit / 100, tbb: bet / 100, tw: payout / 100, ctw: payout / 100,
      np: (payout - debit) / 100,
    } satisfies Partial<SlotCommonResponse>);
    state.hashr = hashResult(state, bet, payout);
    return { state, payout };
  }

  /** 把结算结果转换为 BetHistory 的单条明细，毫秒时间戳由整局服务提供。 */
  genRecord(state: Spin, bt: number) {
    const { roundEvents, ci, ...spin } = state;
    return {
      tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt,
      gd: {
        ...spin, ...panelDetail(state),
        fs: state.fs ?? null, fstc: state.st === config.base ? null : state.fstc,
        fb: null, ab: null, pmt: null, wbn: null, wfg: null, ocr: null, mr: null,
      },
    };
  }
}
