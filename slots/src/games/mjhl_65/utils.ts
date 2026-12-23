import type { SlotCommonResponse as State } from "../../proto/65";
import { config, type Stage } from "./config";

export type Board = Pick<State, "orl" | "ssb" | "rs">;

/** 消除非金色中奖牌并压紧各轴，保留底部缓冲牌；移动中的金牌沿用原编号。 */
export function drop(previous: State) {
  let removed = 0;
  for (const p of previous.ptbr) removed |= 1 << p;
  const orl = new Array<number>(30);
  const ssb: State["ssb"] = {};
  const rs: NonNullable<State["rs"]> = { sspt: {}, rns: [], rnss: [], bsb: [] };
  for (let start = 0; start < 30; start += 6) {
    let dest = start + 6;
    for (let p = start + 5; p >= start; p--) {
      if (!(removed & (1 << p))) orl[--dest] = previous.rl[p];
    }
    rs.rns.push({ Value: new Array<number>(dest - start) });
    rs.rnss.push({ Value: [] });
  }
  let last = 0;
  for (const key in previous.ss) {
    last = Math.max(last, +key);
    const op = previous.ss[key];
    let np = op;
    for (let p = op + 1; p % 6 !== 0; p++) if (removed & (1 << p)) np++;
    if (op !== np) rs.sspt[key] = { op, np };
    ssb[key] = np;
  }
  return { orl, ssb, rs, last };
}

/** 以原盘判定左起连续轴，按符号升序合并消除位置；金额输入与返回均为分。 */
export function evaluate(state: State, unit: number) {
  const { orl, ssb, wp, lw, snww, ptbr } = state;
  let gold = 0;
  for (const k in ssb) gold |= 1 << ssb[k];
  let candidates = 0;
  for (let p = 1; p < 30; p += 6) {
    for (let i = p; i < p + 4; i++) {
      if (orl[i] === config.scatter) state.sc++;
      else if (p === 1) candidates |= 1 << orl[i];
    }
  }
  let total = 0,
    hits = 0;
  const rates: string[] = [];
  for (let id = 2; id <= 9; id++) {
    // 百搭只会由中间三轴的金牌转出，首轴确定所有可能的中奖符号。
    if (!(candidates & (1 << id))) continue;
    let ways = 1,
      cols = 0;
    const positions: number[] = [];
    for (let p = 1; p < 30; p += 6) {
      const before = positions.length;
      for (let i = p; i < p + 4; i++) {
        if (orl[i] === id || orl[i] === config.wild) positions.push(i);
      }
      if (positions.length === before) break;
      ways *= positions.length - before;
      cols++;
    }
    if (cols < 3) continue;
    const rate = config.payouts[id - 2][cols - 3];
    const cents = rate * ways * unit;
    total += cents;
    wp[id] = { Value: positions };
    snww[id] = ways;
    lw[id] = cents / 100;
    rates.push(`"${id}":${rate}.0`);
    for (const pos of positions) {
      const bit = 1 << pos;
      if (!((hits | gold) & bit)) ptbr.push(pos);
      hits |= bit;
    }
  }
  state.rl = hits & gold ? orl.slice() : orl;
  for (const key in ssb) {
    const p = ssb[key];
    if (hits & (1 << p)) state.rl[p] = config.wild;
    else state.ss[key] = p;
  }
  state.lwa = total / 100;
  if (total) state.rwsp = `{${rates.join(",")}}`;
  return total;
}

/** 校验串按分格式化，整元仍保留一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 历史校验串将转化后的原始下标按四行展开，不剔除缓冲格；MT 固定为 1。 */
export function hashResult(state: State, turn: number, bet: number, payout: number) {
  const { rl, wp } = state;
  let hash = `${turn}:`;
  for (let i = 0; i < 4; i++) {
    hash += `${rl[i]};${rl[i + 4]};${rl[i + 8]};${rl[i + 12]};${rl[i + 16]}#`;
  }
  const suffix = `MV#${decimal(bet)}#MT#1#`;
  if (!payout) hash += suffix;
  for (const key in wp) {
    hash += `R#${key}#`;
    for (const p of wp[key].Value) hash += `${Math.floor(p / 4)}${p % 4}`;
    hash += `#${suffix}`;
  }
  return `${hash}MG#${payout ? decimal(payout) : "0"}#`;
}

/** 只有连消结束时才发放夺宝次数；最后一次免费旋转中奖仍须继续掉落。 */
export function nextStage(st: Stage, win: boolean, remaining: number): Stage {
  if (win)
    return st === config.free || st === config.freeCascade ? config.freeCascade : config.cascade;
  return remaining > 0 ? config.free : config.base;
}

/** 把 protobuf 的集合包装和可空值转换为 BetHistory 的 JSON 形状。 */
export function historyDetail(state: State) {
  const { ci, rs, fs, ...gd } = state;
  const win = state.tw > 0;
  return {
    ...gd,
    wp: win
      ? Object.fromEntries(Object.entries(state.wp).map(([id, list]) => [id, list.Value]))
      : null,
    lw: win ? state.lw : null,
    snww: win ? state.snww : null,
    ptbr: win ? state.ptbr : null,
    rwsp: win ? (JSON.parse(state.rwsp) as Record<number, number>) : null,
    ssb: Object.keys(state.ssb).length ? state.ssb : null,
    ss: Object.keys(state.ss).length ? state.ss : null,
    fstc: state.st === config.base ? null : state.fstc,
    fs: fs ? { ...fs } : null,
    rs: rs
      ? {
          sspt: Object.fromEntries(
            Object.entries(rs.sspt).map(([id, { op, np }]) => [id, { op, np }]),
          ),
          rns: rs.rns.map((v) => v.Value),
          rnss: rs.rnss.map((v) => v.Value),
          bsb: rs.bsb,
        }
      : null,
    ab: null,
    pmt: null,
    fb: null,
    wbn: null,
    wfg: null,
    ocr: null,
    mr: null,
  };
}
