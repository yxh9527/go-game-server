import type { RandomInt } from "../../core/baseLogic";
import type { FortuneDragonMultiplierFeature, SlotCommonResponse } from "../../proto/1695365";
import { config } from "./config";

export interface HistoryDetail {
  wp: Record<string, number[]> | null;
  lw: Record<string, number> | null;
  gm: number;
  it: boolean;
  orl: number[];
  fs: { s: number; ts: number; aw: number } | null;
  mf: FortuneDragonMultiplierFeature;
  ssaw: number;
  crtw: number;
  imw: boolean;
  gwt: number;
  pmt: null;
  ab: null;
  sw: number | null;
  ml: number;
  cs: number;
  rl: number[];
  ctw: number;
  cwc: number;
  fstc: { [key: number]: number } | null;
  pcwc: number;
  rwsp: Record<string, number> | null;
  hashr: string;
  fb: null;
  sid: string;
  psid: string;
  st: number;
  nst: number;
  pf: number;
  aw: number;
  wid: number;
  wt: string;
  wk: string;
  wbn: null;
  wfg: null;
  blb: number;
  blab: number;
  bl: number;
  tb: number;
  tbb: number;
  tw: number;
  np: number;
  ocr: null;
  mr: null;
  ge: number[];
}

/** 按当前轴的累计频数和对应符号表取出停轴值。 */
function pickSymbol(draw: number, stops: readonly number[], symbols: readonly number[]) {
  let index = 0;
  while (draw >= stops[index]) index++;
  return symbols[index];
}

/** 各列首格独立抽取，只有列内后两格可以重复上一格。 */
export function rollBoard(free: boolean, random: RandomInt) {
  const dragon = free || random(config.paidStops) < config.dragonStops;
  const reels = dragon ? config.reels.dragon : config.reels.base;
  const rl: number[] = [];
  for (const reel of reels) {
    const total = reel.stops[reel.stops.length - 1];
    rl.push(pickSymbol(random(total), reel.stops, config.symbols));
    for (let row = 1; row < 3; row++) {
      const draw = random(total + reel.repeat);
      rl.push(draw >= total ? rl[rl.length - 1] : pickSymbol(draw, reel.stops, config.symbols));
    }
  }
  return { rl, dragon };
}

/** 生成底部倍数轴，并为普通与金龙模式标记实际生效的轴段。 */
export function rollMultiplier(dragon: boolean, random: RandomInt) {
  const size = dragon
    ? random(1000) < 226 ? 3 : 4
    : random(1000) < 130 ? 1 : 2;
  const stops = config.multiplierStops[size];
  const maximum = stops[stops.length - 1];
  const mt: number[] = [];
  for (let index = 0; index < size; index++) {
    mt.push(pickSymbol(random(maximum), stops, config.multiplierSymbols));
  }
  return multiplierResult(mt);
}

/** 偶数窗口两端的半格不生效；完整格的倍数相加，无完整格时按一倍派彩。 */
export function multiplierResult(mt: number[]) {
  const edge = mt.length % 2 === 0 ? 1 : 0;
  const ms: boolean[] = [];
  const mi: number[] = [];
  let gm = 0;
  for (let index = 0; index < mt.length; index++) {
    const active = index >= edge && index < mt.length - edge;
    ms.push(active);
    if (active) {
      mi.push(index);
      gm += mt[index];
    }
  }
  return { mf: { mt, ms, mi } satisfies FortuneDragonMultiplierFeature, gm: gm || 1 };
}

/** 将分转换成客户端校验串使用的展示金额。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 按五条固定线判定三连，返回协议线赔、校验串和本把派彩。 */
export function evaluate(rl: number[], unit: number, gm: number, turn: number, priorWin: number) {
  const bet = unit * config.lines.length;
  const wp: SlotCommonResponse["wp"] = {};
  const lw: SlotCommonResponse["lw"] = {};
  const suffix = `MV#${decimal(bet)}#MT#${gm}#`;
  let hashr = `${turn}:`;
  for (let row = 0; row < 3; row++) hashr += `${rl[row]};${rl[row + 3]};${rl[row + 6]}#`;
  let baseWin = 0;
  let rates = "";
  for (const [index, line] of config.lines.entries()) {
    const [first, second, third] = line;
    const symbol = rl[first] || rl[second] || rl[third];
    if ((rl[second] && rl[second] !== symbol) || (rl[third] && rl[third] !== symbol)) continue;
    const rate = config.payouts[symbol];
    const key = index + 1;
    wp[key] = { Value: [...line] };
    lw[key] = (rate * unit) / 100;
    rates += `${rates ? "," : ""}"${key}":${rate}.0`;
    baseWin += rate * unit;
    hashr += `R#${symbol}#0${first}1${second - 3}2${third - 6}#${suffix}`;
  }
  const payout = Math.max(0, Math.min(baseWin * gm, bet * config.maxWinMultiplier - priorWin));
  hashr += `${baseWin ? "" : suffix}MG#${payout ? decimal(payout) : "0"}#`;
  const { mw, bw, mgw, smgw } = config.thresholds;
  const gwt = payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3 : payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
  return { bet, payout, wp, lw, rwsp: rates ? `{${rates}}` : "", hashr, gwt };
}

/** 从已结算响应生成历史 gd，不重新开奖或重新计算奖金。 */
export function historyDetail(state: SlotCommonResponse): HistoryDetail {
  const hasWin = state.rwsp.length > 0;
  return {
    wp: hasWin ? Object.fromEntries(Object.entries(state.wp).map(([key, list]) => [key, list.Value])) : null,
    lw: hasWin ? state.lw : null,
    gm: state.gm,
    it: state.it,
    orl: state.rl,
    fs: state.fs ? { s: state.fs.s, ts: state.fs.ts, aw: state.fs.aw } : null,
    mf: state.mf
      ? { mt: [...state.mf.mt], ms: [...state.mf.ms], mi: [...state.mf.mi] }
      : { mt: [], ms: [], mi: [] },
    ssaw: state.ssaw,
    crtw: 0,
    imw: false,
    gwt: state.gwt,
    pmt: null,
    ab: null,
    sw: state.swf?.Value ?? null,
    ml: state.ml,
    cs: state.cs,
    rl: state.rl,
    ctw: state.ctw,
    cwc: state.cwc,
    fstc: state.st === config.free ? state.fstc : null,
    pcwc: state.pcwc,
    rwsp: hasWin ? JSON.parse(state.rwsp) as Record<string, number> : null,
    hashr: state.hashr,
    fb: null,
    sid: state.sid,
    psid: state.psid,
    st: state.st,
    nst: state.nst,
    pf: state.pf,
    aw: state.aw,
    wid: state.wid,
    wt: state.wt,
    wk: state.wk,
    wbn: null,
    wfg: null,
    blb: state.blb,
    blab: state.blab,
    bl: state.bl,
    tb: state.tb,
    tbb: state.tbb,
    tw: state.tw,
    np: state.np,
    ocr: null,
    mr: null,
    ge: state.ge,
  };
}
