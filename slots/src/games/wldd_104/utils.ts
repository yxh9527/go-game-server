import type { SlotCommonResponse as State, WildBanditoRespin } from "../../proto/104";
import { config } from "./config";

/** 压实上一盘未消除的符号（含预备格），保留金框编号，记录移位和待补格数。 */
export function drop(previous: State, state: State) {
  const rs: WildBanditoRespin = { sspt: {}, rns: [], rnss: [], bsb: [] };
  state.rs = rs;
  const removed = new Set(previous.ptbr);
  const positions: number[] = [];
  for (let start = 0; start < 25; start += 5) {
    let dest = start + 5;
    for (let pos = start + 4; pos >= start; pos--) {
      if (removed.has(pos)) continue;
      positions[pos] = --dest;
      state.orl[dest] = previous.rl[pos];
    }
    rs.rns.push({ Value: new Array<number>(dest - start) });
    rs.rnss.push({ Value: [] });
  }
  let last = 0;
  for (const key in previous.ssb) {
    const id = Number(key);
    const op = previous.ss[id];
    if (op === undefined) {
      rs.bsb.push(id);
      continue;
    }
    last = id;
    const np = positions[op];
    state.ssb[id] = np;
    if (np !== op) rs.sspt[id] = { op, np };
  }
  return last;
}

/** 从原盘按符号结算最左连续轴，返回升倍前的整数分。中奖金框转百搭，其余中奖格仅消除一次。 */
export function evaluate(state: State, unit: number) {
  const { orl, ssb, wp, lw, snww, ptbr } = state;
  const rates: Record<number, number> = {};
  const winners = new Set<number>();
  let total = 0;
  for (let i = 0; i < 25; i++) {
    if (i % 5 && orl[i] === config.scatter) state.sc++;
  }
  for (let symbol = 2; symbol <= 10; symbol++) {
    if (orl[1] !== symbol && orl[2] !== symbol && orl[3] !== symbol && orl[4] !== symbol) continue;
    const positions: number[] = [];
    let ways = 1, reels = 0;
    for (let start = 0; start < 25; start += 5) {
      const before = positions.length;
      for (let pos = start + 1; pos < start + 5; pos++) {
        if (orl[pos] === symbol || orl[pos] === config.wild) positions.push(pos);
      }
      const count = positions.length - before;
      if (!count) break;
      reels++;
      ways *= count;
    }
    if (reels < 3) continue;
    const rate = config.payouts[symbol - 2][reels - 3];
    const amount = rate * ways * unit;
    rates[symbol] = rate;
    wp[symbol] = { Value: positions };
    snww[symbol] = ways;
    lw[symbol] = amount / 100;
    total += amount;
    for (const pos of positions) winners.add(pos);
  }
  state.rl = orl;
  if (!total) {
    state.ss = ssb;
    return 0;
  }
  for (const key in ssb) {
    const pos = ssb[key];
    if (winners.delete(pos)) {
      if (state.rl === orl) state.rl = orl.slice();
      state.rl[pos] = config.wild;
    } else state.ss[key] = pos;
  }
  for (const pos of winners) ptbr.push(pos);
  state.rwsp = JSON.stringify(rates).replace(/:(\d+)(?=[,}])/g, ":$1.0");
  return total;
}

/** 夺宝在整次连消结束时统一计数，避免同一批夺宝重复加转。 */
export function freeAward(state: State) {
  return !state.ptbr.length && state.sc >= config.trigger
    ? config.freeSpins + (state.sc - config.trigger) * config.extraSpins
    : 0;
}

/** 有奖优先继续落盘，无奖才进入下一次免费旋转或结束整局。 */
export function nextStage(free: boolean, win: number, remaining: number) {
  if (win) return free ? config.freeCascade : config.cascade;
  return remaining ? config.free : config.base;
}

/** 按当把实派与基础投注的整数分比值判定赢分展示等级。 */
export function winTier(payout: number, bet: number) {
  const { mw, bw, mgw, smgw } = config.thresholds;
  if (payout >= bet * smgw) return 4;
  if (payout >= bet * mgw) return 3;
  if (payout >= bet * bw) return 2;
  return payout >= bet * mw ? 1 : -1;
}

/** 校验串金额至少保留一位小数，非整角金额保留两位。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 按可见原盘逐行输出，中奖坐标从零开始，逐符号附上本局投注和当前适用倍数。 */
export function hashResult(state: State, bet: number, payout: number) {
  const { orl, wp, fstc, gm, fs } = state;
  let text = `${(fstc[4] ?? 0) + (fstc[21] ?? 0) + (fstc[22] ?? 0)}:`;
  for (let row = 1; row <= 4; row++) {
    text += `${orl[row]};${orl[row + 5]};${orl[row + 10]};${orl[row + 15]};${orl[row + 20]}#`;
  }
  const suffix = `MV#${decimal(bet)}#MT#${fs?.gm ?? gm}#`;
  if (!payout) text += suffix;
  for (const symbol in wp) {
    text += `R#${symbol}#`;
    for (const pos of wp[symbol].Value) text += `${Math.floor(pos / 5)}${pos % 5 - 1}`;
    text += `#${suffix}`;
  }
  return `${text}MG#${payout ? decimal(payout) : "0"}#`;
}

/** 历史空映射为 null；重落子消息里的空列表和空变换表仍需保留。 */
function nullable<T extends object>(map: T) {
  return Object.keys(map).length ? map : null;
}

/** 将生成类型中的包装列表、赔率文本和可空字段还原为 BetHistory 的 JSON 形状。 */
export function historyDetail(state: State) {
  const { ci: _ci, rs, ...detail } = state;
  return {
    ...detail,
    wp: state.rwsp
      ? Object.fromEntries(Object.entries(state.wp).map(([k, list]) => [k, list.Value]))
      : null,
    lw: nullable(state.lw),
    snww: nullable(state.snww),
    ssb: nullable(state.ssb),
    ss: nullable(state.ss),
    ptbr: state.ptbr.length ? state.ptbr : null,
    fstc: nullable(state.fstc),
    rwsp: state.rwsp ? JSON.parse(state.rwsp) as Record<number, number> : null,
    rs: rs ? { ...rs, rns: rs.rns.map((l) => l.Value), rnss: rs.rnss.map((l) => l.Value) } : null,
    fs: state.fs ?? null,
    ab: null, pmt: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
  };
}
