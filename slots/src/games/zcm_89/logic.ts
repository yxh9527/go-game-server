import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse as Spin, type LuckyNekoBetRequest as Request } from "../../proto/89";
import { config } from "./config";
import { drop, evaluate, hashResult, historyDetail, multiplier, nextStage, pick, roll, winType, type Board } from "./utils";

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

export class Logic extends BaseLogic<Request, Spin> {
  /** 初次入场使用静态展示盘，重连不推进连消和免费状态，余额由服务提供（分）。 */
  gameInfo(cents: number, previous?: Spin, currency = "PGC"): Spin {
    const bl = cents / 100;
    const current = previous ?? Spin.create({
      sid: "0", psid: "0", st: config.base, nst: config.base,
      wt: "C", wk: "0_C", cs: 0.3, ml: 2, bl, gwt: -1, lcm: 1,
      rl: [...config.initial.rl], orl: [...config.initial.orl], trl: [...config.initial.trl],
      now: config.initial.now, nowpr: [...config.initial.nowpr],
      esb: int32Lists(config.initial.esb), ebb: cloneBlocks(config.initial.ebb),
      es: int32Lists(config.initial.es), eb: cloneBlocks(config.initial.eb),
      rwsp: "null",
    });
    return {
      ...current,
      ci: {
        bl, cc: currency, inwe: false, iuwe: false, gcs: {},
        cs: config.coinCents.map((coin) => coin / 100), ml: [...config.levels],
        mxl: config.baseBet, wt: config.thresholds,
      },
    };
  }

  /** 免费次数耗尽后仍可能继续连消，只有回到付费态才算结清。 */
  complete(state: Spin) {
    return state.nst === config.base;
  }

  /** 整局事件为已展示各把事件的有序并集。仅凭首把无法推断后续才出现的猫或免费事件。 */
  events(first: Spin, count: number, _last: Spin, turns: readonly { state: Spin }[]) {
    const events = new Set(first.ge);
    if (count > 1 && first.nst === config.free) events.add(2);
    for (const { state } of turns) for (const event of state.ge) events.add(event);
    return [...events].sort((a, b) => a - b);
  }

  /** 只在付费首转扣除 20 个基础注；所有续转必须沿用同一档位，不支持购买免费局。 */
  protected stake({ cs, ml, fb }: Request, previous: Spin) {
    if (fb !== 0 || !config.coinCents.some((coin) => cs === coin / 100) || !config.levels.some((n) => n === ml)) {
      throw new SpinError("INVALID_STAKE");
    }
    if (previous.nst !== config.base) {
      if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
      return 0;
    }
    return Math.round(cs * 100) * ml * config.baseBet;
  }

  /** 先生成完整双轴盘面。连消仅抽补位和银转金的符号，其余由上把盘面确定。 */
  protected genSymbol(previous: Spin, random: RandomInt): Board {
    if (previous.nst === config.base || previous.nst === config.free) {
      return roll(previous.nst === config.free, random);
    }
    return drop(previous, (col, _pos, transform) => pick(transform ? config.transform : config.refill[col], random));
  }

  /** 当把判奖与展示字段不依赖缺失前缀；金额在进入协议前保持整数分。 */
  protected outcome(request: Request, st: number, sid: string, psid: string, board: Board) {
    const unit = Math.round(request.cs * 100) * request.ml;
    const bet = unit * config.baseBet;
    const { state, raw, cats, extra } = evaluate(board, unit);
    const ge = [st === config.free ? 2 : 1, 11];
    if (cats && raw) ge.unshift(3);
    Object.assign(state, {
      sid, psid, st, ge, wt: "C", wk: request.wk, pf: request.pf, cs: request.cs, ml: request.ml,
      tbb: bet / 100, tb: st === config.base ? bet / 100 : 0,
      pcwc: st === config.base && raw ? 1 : 0,
    } satisfies Partial<Spin>);
    return { state, bet, raw, cats, extra };
  }

  /** 对整局沿用 psid 和累计奖；每次新免费转重置本次连消奖，但继承免费阶段的猫。 */
  protected resolve(request: Request, previous: Spin, sid: string, balanceAfterDebit: number, random: RandomInt) {
    const st = previous.nst;
    const paid = st === config.base;
    const free = st === config.free || st === config.freeCascade;
    const cascade = st === config.cascade || st === config.freeCascade;
    const board = this.genSymbol(previous, random);
    const { state, raw, bet, cats, extra } = this.outcome(request, st, sid, paid ? sid : previous.psid, board);
    const debit = paid ? bet : 0;
    const keepCats = cascade || (free && (previous.st === config.free || previous.st === config.freeCascade));
    state.lcc = (keepCats ? previous.lcc : 0) + cats;
    state.lcm = multiplier(free, state.lcc);
    const payout = raw * state.lcm;
    if (!paid) state.fstc = { ...previous.fstc, [st]: (previous.fstc[st] ?? 0) + 1 };
    if (free || extra) {
      const prior = free ? previous.fs : undefined;
      state.fs = {
        aw: free ? (Math.round(prior!.aw * 100) + payout) / 100 : 0,
        s: (prior?.s ?? 0) - Number(st === config.free) + extra,
        ts: (prior?.ts ?? 0) + extra,
        lwa: raw / 100, nosa: extra,
      };
    }
    state.nst = nextStage(free, raw, state.fs?.s ?? 0);
    state.cwc = raw ? previous.cwc + 1 : 0;
    state.aw = ((paid ? 0 : Math.round(previous.aw * 100)) + payout) / 100;
    state.ssaw = ((cascade ? Math.round(previous.ssaw * 100) : 0) + payout) / 100;
    state.blb = (balanceAfterDebit + debit) / 100;
    state.blab = balanceAfterDebit / 100;
    state.bl = (balanceAfterDebit + payout) / 100;
    state.ctw = state.tw = payout / 100;
    state.np = (payout - debit) / 100;
    state.gwt = winType(payout, bet);
    const turn = Object.values(state.fstc).reduce((sum, n) => sum + n, 0);
    state.hashr = hashResult(state, turn, bet, payout);
    return { state, payout };
  }

  /** 仅投影已结算响应和服务端投注时间，不在历史查询时重新判奖。 */
  genRecord(state: Spin, bt: number) {
    return { tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt, gd: historyDetail(state) };
  }
}
