import type { RandomInt } from "../../core/baseLogic";
import { config } from "./config";

// 块的位置和边框都是停轴的一部分；bt=2 为普通块，bt=1 的 ls=2/1 为银/金框。
type Frame = { fp: number; lp: number; bt: number; ls: number };
type Frames = Record<string, Frame>;
type Positions = Record<string, number[]>;
export type Board = { orl: number[]; ebb: Frames | null };

/** 按非负整数权重抽取一个下标。 */
function pick(weights: readonly number[], random: RandomInt) {
  let sum = 0;
  for (const weight of weights) sum += weight;
  let draw = random(sum);
  for (let i = 0; i < weights.length; i++) if ((draw -= weights[i]) < 0) return i;
  throw new RangeError("INVALID_RANDOM");
}

/** 先确定各轴的格块，再按块抽取图案；特殊图案只占单格。 */
export function roll(free: boolean, random: RandomInt): Board {
  const mode = free ? 1 : 0;
  const orl: number[] = [];
  const ebb: Frames = {};
  let id = 0;
  for (let c = 0; c < 6; c++) {
    const shape = c === 0 || c === 5 ? "111111"
      : config.shapes[pick(c === 1 || c === 4 ? config.outer : config.inner, random)];
    const [wild, scatter] = config.singles[mode][c];
    let hasScatter = false;
    for (const digit of shape) {
      const height = Number(digit);
      if (height === 1) {
        const draw = random(10000);
        if (draw < wild) {
          orl.push(config.wild);
          continue;
        }
        if (!hasScatter && draw < wild + scatter) {
          orl.push(config.scatter);
          hasScatter = true;
          continue;
        }
      } else {
        const silver = random(1000) < config.silverPerThousand[mode];
        ebb[++id] = { fp: orl.length, lp: orl.length + height - 1, bt: silver ? 1 : 2, ls: silver ? 2 : 1 };
      }
      const symbol = pick(config.symbols[mode][c], random) + 2;
      for (let j = 0; j < height; j++) orl.push(symbol);
    }
  }
  return { orl, ebb: id ? ebb : null };
}

/** 补位是独立单格；银框变金框另抽一次普通图案。 */
export function refill(pos: number, silver: boolean, free: boolean, random: RandomInt) {
  return silver ? pick(config.replace, random) + 2 : pick(config.refill[free ? 1 : 0][Math.floor(pos / 6)], random);
}

/** 返回整块的连续列优先坐标。 */
function cells({ fp, lp }: Frame) {
  const result: number[] = [];
  for (let i = fp; i <= lp; i++) result.push(i);
  return result;
}

/** 按消除前盘面判最长连续轴；重叠块的每个格子只归属编号最小的块。金额以分计。 */
export function evaluate({ orl, ebb }: Board, unit: number) {
  const owner = new Array<string | undefined>(36);
  const nowpr = [6, 6, 6, 6, 6, 6];
  const esb: Positions | null = ebb && {};
  for (const key in ebb) {
    const frame = ebb[key];
    const col = Math.floor(frame.fp / 6);
    nowpr[col]++;
    for (const p of (esb![key] = cells(frame))) {
      if (!owner[p]) {
        owner[p] = key;
        nowpr[col]--;
      }
    }
  }
  const now = nowpr.reduce((a, b) => a * b);
  const wp: Positions = {};
  const bwp: Record<number, number[][]> = {};
  const snww: Record<number, number> = {};
  const rwsp: Record<number, number> = {};
  const lw: Record<number, number> = {};
  const won = new Set<number>();
  let raw = 0;
  for (let symbol = 2; symbol < config.payouts.length; symbol++) {
    if (orl.lastIndexOf(symbol, 5) < 0) continue;
    const positions: number[] = [];
    const blocks: number[][] = [];
    let col = 0, ways = 1;
    for (; col < 6; col++) {
      const before = blocks.length;
      for (let i = col * 6; i < col * 6 + 6; i++) {
        if (orl[i] !== symbol && orl[i] !== config.wild) continue;
        if (owner[i] && owner[i] === owner[positions.at(-1)!]) blocks[blocks.length - 1].push(i);
        else blocks.push([i]);
        positions.push(i);
      }
      if (before === blocks.length) break;
      ways *= blocks.length - before;
    }
    if (col < 3) continue;
    const rate = config.payouts[symbol][col - 3];
    const win = rate * ways * unit;
    wp[symbol] = positions;
    bwp[symbol] = blocks;
    snww[symbol] = ways;
    rwsp[symbol] = rate;
    lw[symbol] = win / 100;
    raw += win;
    for (const pos of positions) won.add(pos);
  }

  // 先以全部命中格判定框首格，再统一保护银/金框，避免共享百搭被重复消除。
  let rl = orl, eb = ebb, es = esb;
  if (raw && ebb) {
    eb = {};
    es = {};
    const protectedCells: number[] = [];
    for (const key in ebb) {
      const frame = ebb[key];
      if (!won.has(frame.fp)) eb[key] = frame;
      else if (frame.bt === 1) {
        protectedCells.push(...esb![key]);
        if (frame.ls === 2) eb[key] = { ...frame, ls: 1 };
        else {
          if (rl === orl) rl = orl.slice();
          rl.fill(config.wild, frame.fp, frame.lp + 1);
        }
      }
      if (eb[key]) es[key] = esb![key];
    }
    for (const pos of protectedCells) won.delete(pos);
  }
  let scatter = 0;
  for (const s of orl) if (s === config.scatter) scatter++;
  const panel = {
    orl, rl, ebb, esb, eb, es, now, nowpr,
    wp: raw ? wp : null, bwp: raw ? bwp : null, snww: raw ? snww : null,
    rwsp: raw ? rwsp : null, lw: raw ? lw : null, ptbr: raw ? [...won] : null,
  };
  return { panel, raw, scatter };
}

// 连消和校验串只依赖这些盘面数据。
export type Panel = Board & {
  rl: number[];
  eb: Frames | null;
  es: Positions | null;
  wp: Positions | null;
  ptbr: number[] | null;
};

export type Drop = {
  esst: Record<string, { os: number; ns: number }>;
  espt: Record<string, { op: number[]; np: number[] }>;
  rns: number[][];
  bweb: Frames;
};

/** 只从前一把结算结果推导下落、框位移和拆框，随机源仅提供空位与银框的新图案。 */
export function tumble(prev: Panel, draw: (pos: number, silver: boolean) => number) {
  const orl = new Array<number>(36);
  const rns: number[][] = [];
  const shift = new Array<number>(36);
  const removed = new Set(prev.ptbr);
  for (let c = 0; c < 6; c++) {
    const start = c * 6;
    let empty = 0;
    for (let i = start + 5; i >= start; i--) {
      shift[i] = empty;
      // 历史中第四轴有 -1 空位，补位时一并压实，不计入中奖消除坐标。
      if (removed.has(i) || prev.rl[i] === -1) empty++;
      else orl[i + empty] = prev.rl[i];
    }
    const incoming: number[] = [];
    for (let i = start; i < start + empty; i++) incoming.push(orl[i] = draw(i, false));
    rns.push(incoming);
  }
  const ebb: Frames = {}, bweb: Frames = {};
  const esst: Record<string, { os: number; ns: number }> = {};
  const espt: Record<string, { op: number[]; np: number[] }> = {};
  const moved = new Set<number>(), replaced = new Set<number>();
  let count = 0;
  for (const key in prev.ebb) {
    const old = prev.ebb[key];
    const frame = prev.eb![key];
    if (!frame) {
      if (old.bt === 1) {
        bweb[key] = { ...old, ls: 0 };
        esst[key] = { os: prev.orl[old.fp], ns: config.wild };
      }
      continue;
    }
    // 旧版空位掉落可能留下重合的框；同一底格只移动一次，框号不重新排列。
    const offset = moved.has(frame.lp) ? 0 : shift[frame.lp];
    moved.add(frame.lp);
    const next = offset ? { ...frame, fp: frame.fp + offset, lp: frame.lp + offset } : frame;
    ebb[key] = next;
    count++;
    if (offset) espt[key] = { op: prev.es![key], np: cells(next) };
    if (old.ls !== frame.ls) {
      const duplicate = replaced.has(frame.lp);
      const ns = duplicate ? 0 : draw(next.fp, true);
      esst[key] = { os: prev.orl[frame.fp], ns };
      if (!duplicate) orl.fill(ns, next.fp, next.lp + 1);
      replaced.add(frame.lp);
    }
  }
  return { orl, ebb: count ? ebb : null, rs: { esst, espt, rns, bweb } };
}

/** 以本把实付奖金和原注（分）划分显示等级。 */
export function grade(payout: number, bet: number) {
  const { mw, bw, mgw, smgw } = config.thresholds;
  return payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3 : payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
}

/** 历史金额保留一位或两位小数，未中奖的 MG 单独为 0。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 校验串用变换后的行序矩阵、按符号排序的原始赢格和乘倍后的本把奖金。 */
export function hashResult(turn: number, { rl, wp }: Panel, bet: number, factor: number, payout: number) {
  let text = `${turn}:`;
  for (let i = 0; i < 6; i++) text += `${rl[i]};${rl[i+6]};${rl[i+12]};${rl[i+18]};${rl[i+24]};${rl[i+30]}#`;
  const suffix = `MV#${decimal(bet)}#MT#${factor}#`;
  if (!wp) text += suffix;
  for (const key in wp) {
    text += `R#${key}#`;
    for (const p of wp[key]) text += `${Math.floor(p / 6)}${p % 6}`;
    text += `#${suffix}`;
  }
  return `${text}MG#${payout ? decimal(payout) : "0"}#`;
}
