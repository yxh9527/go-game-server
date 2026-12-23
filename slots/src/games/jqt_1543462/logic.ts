import { BaseLogic, SpinError, type RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse, type FortuneRabbitBetRequest } from "../../proto/1543462";
import { config } from "./config";
import { cashPrizes, hashResult, payLines, rollBoard, winTier, type Board } from "./utils";

// 同一候选的财富旋转共享事件并集，供服务层从首把汇总；不属于单把协议或 gd。
type State = SlotCommonResponse & { roundEvents?: number[] };

export class Logic extends BaseLogic<FortuneRabbitBetRequest, State> {
  /** 初次入场展示普通盘，重连保留已播放的结果，余额取服务端传入的分。 */
  gameInfo(balance: number, previous?: State, currency = "PGC"): SlotCommonResponse {
    const bl = balance / 100;
    const current: State = previous ?? SlotCommonResponse.create({
      sid: "0", psid: "0", st: config.base, nst: config.base, pf: 2,
      wt: "C", wk: "0_C", cs: 0.3, ml: 2, gwt: -1,
      rl: [...config.initial.rl], orl: [...config.initial.orl],
      cpf: Object.fromEntries(
        Object.entries(config.initial.cpf).map(([key, block]) => [key, { ...block }]),
      ),
    });
    const { roundEvents: _events, ...visible } = current;
    return {
      ...visible, bl,
      ci: {
        bl, inwe: false, iuwe: false, cc: currency, gcs: {},
        cs: config.coinCents.map((cents) => cents / 100), ml: [...config.levels],
        mxl: config.lines.length, wt: config.thresholds, maxwm: { Value: config.maxWinMultiplier },
      },
    };
  }

  /** 末把仍带 fs，下一状态回到普通局才结清。 */
  complete(state: State) {
    return state.nst === config.base;
  }

  /** 预占只报当前事件，最终历史合并全部已生成旋转的事件。 */
  events(first: State, count: number) {
    return count === 1 ? first.ge : first.roundEvents!;
  }

  /** 只在主旋转扣十份线注（分），财富续转锁定触发时的档位。 */
  protected stake({ cs, ml }: FortuneRabbitBetRequest, previous: State) {
    const coin = config.coinCents.find((c) => c / 100 === cs);
    if (!coin || !config.levels.some((level) => level === ml)) throw new SpinError("INVALID_STAKE");
    if (previous.nst === config.free) {
      if (cs !== previous.cs || ml !== previous.ml) throw new SpinError("FREE_STAKE_LOCKED");
      return 0;
    }
    return coin * ml * config.lines.length;
  }

  /** 按已抽定的模式生成停轴及奖金图案的印面，不计算中奖。 */
  protected genSymbol(fortune: boolean, random: RandomInt): Board {
    return rollBoard(fortune, random);
  }

  /** 逐把计算线奖和现金奖；付费触发把就是第一次财富旋转，整局共用同一封顶额度。 */
  protected resolve(
    { cs, ml, pf, wk }: FortuneRabbitBetRequest,
    previous: State,
    sid: string,
    balanceAfterDebit: number,
    random: RandomInt,
  ) {
    const st = previous.nst;
    const free = st === config.free;
    const turn = free ? (previous.fstc[st] ?? 0) + 1 : 0;
    // 付费把先决定是否进入财富模式；集齐奖金格只影响当把派彩，不触发模式。
    const { paid, feature, tease } = config.frequencies;
    const mode = free ? 0 : random(paid);
    const fortune = mode < feature;
    const { rl, faces } = this.genSymbol(fortune, random);
    const unit = Math.round(cs * 100) * ml;
    const bet = unit * config.lines.length;
    const debit = free ? 0 : bet;
    const state: State = SlotCommonResponse.create();
    state.rl = state.orl = rl;
    const lines = fortune ? 0 : payLines(state, unit);
    const cash = cashPrizes(state, faces, bet);
    const prior = free ? Math.round(previous.aw * 100) : 0;
    const available = bet * config.maxWinMultiplier - prior;
    const payout = Math.min(lines + cash.win, available);
    const imw = payout === available;
    const aw = (prior + payout) / 100;
    const tw = payout / 100;
    if (fortune) {
      const s = imw ? 0 : (free ? previous.fs!.s : config.freeSpins) - 1;
      // 历史最后一把的 fs.aw 停留在转前，包含末把奖金的总额只写在外层 aw。
      state.fs = { s, ts: config.freeSpins, aw: s ? aw : prior / 100 };
    }
    const nst = state.fs?.s ? config.free : config.base;
    const event = cash.win ? 3 : nst;
    if (fortune) {
      const events = free ? previous.roundEvents ?? [...previous.ge] : [11];
      if (!events.includes(event)) {
        events.push(event);
        events.sort((a, b) => a - b);
      }
      state.roundEvents = events;
    }
    Object.assign(state, {
      sid, psid: free ? previous.psid : sid, st, nst, pf, wk, wt: "C", cs, ml,
      aw, tw, ctw: tw, np: (payout - debit) / 100, tb: debit / 100, tbb: bet / 100,
      blb: (balanceAfterDebit + debit) / 100, blab: balanceAfterDebit / 100,
      bl: (balanceAfterDebit + payout) / 100,
      cwc: payout ? previous.cwc + 1 : 0, pcwc: payout && !free ? previous.pcwc + 1 : 0,
      fstc: free ? { [st]: turn } : {}, ge: [event, 11],
      // 普通盘预告只影响演出，不改变赔率、停轴或下一状态。
      ift: !fortune && mode < feature + tease, iff: nst === config.free,
      cptw: cash.win / 100, crtw: (lines + cash.win - payout) / 100, imw,
      gwt: winTier(payout, bet), hashr: hashResult(state, turn, bet, payout, cash.half),
    } satisfies Partial<SlotCommonResponse>);
    return { state, payout };
  }

  /** 只投影已结算的单把响应，将 protobuf 包装和空值转换为 BetHistory 的 JSON 口径。 */
  genRecord(state: State, bt: number) {
    const { ci: _ci, roundEvents: _events, ...spin } = state;
    const gd = {
      ...spin,
      fs: state.fs ? { ...state.fs } : null,
      fstc: state.st === config.free ? state.fstc : null,
      rwsp: state.rwsp ? JSON.parse(state.rwsp) as Record<string, number> : null,
      wp: state.rwsp ? Object.fromEntries(Object.entries(state.wp).map(([k, v]) => [k, v.Value])) : null,
      lw: state.rwsp ? state.lw : null,
      cpf: Object.fromEntries(Object.entries(state.cpf).map(([k, v]) => [k, { ...v }])),
      ab: null, pmt: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
    };
    return { tid: state.sid, tba: state.tb, twla: state.np, bl: state.bl, bt, gd };
  }
}
