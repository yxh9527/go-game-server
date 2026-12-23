import type { RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse as Spin, type Int32List, type LuckyNekoRespin } from "../../proto/89";
import { config } from "./config";

export type Board = Pick<Spin, "rl" | "trl" | "ebb" | "rs">;

/** 按整数频数抽下标；限制夺宝时只跳过该符号，不重抽整列。 */
export function pick(weights: readonly number[], random: RandomInt, skipScatter = false) {
  let total = 0;
  for (const weight of weights) total += weight;
  let draw = random(total - (skipScatter ? weights[config.scatter] : 0));
  for (let i = 0; i < weights.length; i++) {
    if (skipScatter && i === config.scatter) continue;
    if ((draw -= weights[i]) < 0) return i;
  }
  throw new RangeError("INVALID_RANDOM_DRAW");
}

/** 每轴先抽高度组合，再按单格或合并块抽符号；两个边轴和顶轴均为单格。 */
export function roll(free: boolean, random: RandomInt): Board {
  const reels = free ? config.freeReels : config.baseReels;
  const rl: number[] = [], trl: number[] = [];
  const ebb: Spin["ebb"] = {};
  let id = 0;
  for (let col = 0; col < 7; col++) {
    const edge = col === 0 || col === 5;
    const layout = edge ? "11111" : col === 6 ? "1111" : config.layouts[pick(reels.heights[col - 1], random)];
    const strip = col === 6 ? trl : rl;
    let scatter = false;
    for (const digit of layout) {
      const size = Number(digit);
      const weights = size === 1 ? reels.singles[col] : reels.blocks[col - 1];
      const symbol = pick(weights, random, size > 2 || ((edge || col === 6) && scatter));
      if (symbol === config.scatter) scatter = true;
      const fp = strip.length;
      for (let i = 0; i < size; i++) strip.push(symbol);
      if (size === 1) continue;
      const silver = symbol !== config.scatter && random(1000) < reels.silverPermille;
      ebb[++id] = {
        fp, lp: strip.length - 1,
        bt: silver ? config.framed : config.plain,
        ls: silver ? config.silver : config.gold,
      };
    }
  }
  return { rl, trl, ebb };
}

/** 按符号编号和中奖位置的顺序去重；保留中奖的金银框，不消除其占用的格子。 */
function removals(state: Spin) {
  const positions = new Set<number>();
  for (const { Value } of Object.values(state.wp)) for (const pos of Value) positions.add(pos);
  for (const block of Object.values(state.eb)) {
    if (block.bt !== config.framed) continue;
    for (let i = block.fp; i <= block.lp; i++) positions.delete(i);
  }
  return positions;
}

/** 主盘各列向下压实，顶轴向左压实。保留原块号，仅为空格和中奖银框索取新符号。 */
export function drop(previous: Spin, draw: (col: number, pos: number, transform: boolean) => number): Board {
  const removed = removals(previous);
  const rl = new Array<number>(30);
  const ebb: Spin["ebb"] = {};
  const rs: LuckyNekoRespin = { esst: {}, espt: {}, rns: [], trns: [], bweb: {} };
  const shifts = new Array<number>(30);
  for (let col = 0; col < 6; col++) {
    const start = col * 5;
    let dest = start + 5;
    for (let pos = dest - 1; pos >= start; pos--) {
      if (removed.has(pos)) continue;
      rl[--dest] = previous.rl[pos];
      shifts[pos] = dest - pos;
    }
    const fresh: number[] = [];
    for (let pos = start; pos < dest; pos++) fresh.push(rl[pos] = draw(col, pos, false));
    rs.rns.push({ Value: fresh });
  }
  const won = Object.values(previous.wp);
  for (const [key, block] of Object.entries(previous.eb)) {
    const id = Number(key);
    const shift = shifts[block.fp];
    const fp = block.fp + shift, lp = block.lp + shift;
    const next = { ...block, fp, lp };
    ebb[id] = next;
    if (shift) {
      const op = previous.es[id].Value;
      rs.espt[id] = { op, np: op.map((pos) => pos + shift) };
    }
    if (block.bt !== config.framed || !won.some((w) => w.Value.includes(block.fp))) continue;
    const wild = previous.ebb[id].ls === config.gold;
    const ns = wild ? config.wild : draw(Math.floor(fp / 5), fp, true);
    if (wild) next.bt = config.plain;
    rs.esst[id] = { os: previous.rl[block.fp], ns };
    rl.fill(ns, fp, lp + 1);
  }
  const trl = previous.trl.filter((_, i) => !previous.tptbr.includes(i));
  while (trl.length < 4) {
    const symbol = draw(6, trl.length, false);
    trl.push(symbol);
    rs.trns.push(symbol);
  }
  return { rl, trl, ebb, rs };
}

/** 计算有效格和各轴路数。新猫按块加倍，但动画需要块内的全部物理下标。 */
function indexBoard(state: Spin) {
  const { rl, trl, ebb, rs } = state;
  const cells: Int32List[] = [];
  const ids: number[] = [];
  state.nowpr = [5, 6, 6, 6, 6, 5];
  for (const [key, block] of Object.entries(ebb)) {
    const id = Number(key);
    const { fp, lp } = block;
    const Value: number[] = [];
    for (let pos = fp; pos <= lp; pos++) Value.push(pos);
    ids[fp] = id;
    state.nowpr[Math.floor(fp / 5)] -= lp - fp;
    state.es[id] = state.esb[id] = cells[fp] = { Value };
    state.eb[id] = block;
  }
  state.now = state.nowpr.reduce((product, n) => product * n, 1);
  let cats = 0, scatters = 0;
  for (let pos = 0; pos < rl.length;) {
    const size = cells[pos]?.Value.length ?? 1;
    if (rl[pos] === config.scatter) scatters++;
    if (rl[pos] === config.cat && (!rs || pos % 5 < rs.rns[Math.floor(pos / 5)].Value.length || rs.esst[ids[pos]])) {
      cats++;
      for (let i = 0; i < size; i++) state.lcrp.push(pos + i);
    }
    pos += size;
  }
  for (const [i, symbol] of trl.entries()) {
    if (symbol === config.scatter) scatters++;
    if (symbol === config.cat && (!rs || i >= trl.length - rs.trns.length)) {
      cats++;
      state.lctp.push(i);
    }
  }
  return { cells, ids, cats, scatters };
}

/** 从首轴逐种符号向右取最长连续路，顶轴占第 2 至 5 轴各一路。返回未乘猫倍数的整数分。 */
export function evaluate(board: Board, unit: number) {
  const state = Spin.create();
  const { rl, trl } = board;
  Object.assign(state, board, { orl: rl });
  const { cells, ids, cats, scatters } = indexBoard(state);
  const rates: Record<number, number> = {};
  const top = new Set<number>();
  let raw = 0;
  for (let symbol: number = config.cat; symbol < config.cat + config.payouts.length; symbol++) {
    const first = rl.indexOf(symbol);
    if (first < 0 || first >= 5) continue;
    const hits: Int32List[] = [], above: number[] = [];
    let ways = 1, col = 0;
    for (; col < 6; col++) {
      const before = hits.length + above.length;
      for (let pos = col * 5; pos < col * 5 + 5;) {
        const block = cells[pos];
        if (rl[pos] === symbol || rl[pos] === config.wild) hits.push(block ?? { Value: [pos] });
        pos += block?.Value.length ?? 1;
      }
      if (trl[col - 1] === symbol || trl[col - 1] === config.wild) above.push(col - 1);
      const count = hits.length + above.length - before;
      if (!count) break;
      ways *= count;
    }
    if (col < 3) continue;
    const rate = config.payouts[symbol - config.cat][col - 3];
    rates[symbol] = rate;
    state.snww[symbol] = ways;
    state.lw[symbol] = (unit * ways * rate) / 100;
    raw += unit * ways * rate;
    state.bwp[symbol] = { Value: hits };
    const positions: number[] = [];
    for (const { Value } of hits) {
      positions.push(...Value);
      const id = ids[Value[0]];
      if (!id) continue;
      const block = board.ebb[id];
      if (block.bt === config.plain) {
        delete state.eb[id];
        delete state.es[id];
      } else if (block.ls === config.silver) {
        state.eb[id] = { ...block, ls: config.gold };
      }
    }
    state.wp[symbol] = { Value: positions };
    if (above.length) {
      state.twp[symbol] = { Value: above };
      for (const pos of above) top.add(pos);
    }
  }
  state.tptbr = [...top];
  state.rwsp = raw ? JSON.stringify(rates).replace(/:(\d+)/g, ":$1.0") : "null";
  const extra = !raw && scatters >= config.trigger
    ? config.freeSpins + (scatters - config.trigger) * config.extraSpins : 0;
  return { state, raw, cats, extra };
}

/** 主游戏未出猫为一倍，首猫改为两倍；免费游戏从两倍起累加。 */
export function multiplier(free: boolean, cats: number) {
  return Math.max(1, (free ? config.freeMultiplier : 0) + cats * config.catMultiplier);
}

/** 有奖优先连消，免费次数只在无奖时决定是否回到付费态。 */
export function nextStage(free: boolean, raw: number, remaining: number) {
  if (raw) return free ? config.freeCascade : config.cascade;
  return remaining ? config.free : config.base;
}

/** 按当把实际派彩与原注的整数分比较展示档位。 */
export function winType(win: number, bet: number) {
  const { mw, bw, mgw, smgw } = config.thresholds;
  return win >= bet * smgw ? 4 : win >= bet * mgw ? 3 : win >= bet * bw ? 2 : win >= bet * mw ? 1 : -1;
}

/** 校验串的金额至少保留一位小数，非整角保留两位。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 按行写主盘，再按符号编号写中奖坐标；顶轴影响路数但不写入校验串。 */
export function hashResult(state: Spin, turn: number, bet: number, win: number) {
  const { rl, wp, lcm } = state;
  let text = `${turn}:`;
  for (let i = 0; i < 5; i++) text += `${rl[i]};${rl[i+5]};${rl[i+10]};${rl[i+15]};${rl[i+20]};${rl[i+25]}#`;
  const stake = `MV#${decimal(bet)}#MT#${lcm}#`;
  if (!win) text += stake;
  for (const [symbol, { Value }] of Object.entries(wp)) {
    text += `R#${symbol}#`;
    for (const pos of Value) text += `${Math.floor(pos / 5)}${pos % 5}`;
    text += `#${stake}`;
  }
  return `${text}MG#${win ? decimal(win) : "0"}#`;
}

/** 历史 JSON 使用裸数组，不保留 protobuf 的 Int32List 包装。 */
function lists(map: Spin["wp"]): Record<string, number[]> {
  return Object.fromEntries(Object.entries(map).map(([key, value]) => [key, value.Value]));
}

/** 从结算盘投影历史；没有块和有块但本把全部消除分别对应 null 和空对象。 */
export function historyDetail(state: Spin) {
  const { rs, fs, ci: _ci, ...spin } = state;
  const blocks = Object.keys(state.ebb).length > 0;
  const won = Object.keys(state.wp).length > 0;
  return {
    ...spin,
    wp: won ? lists(state.wp) : null,
    bwp: won ? Object.fromEntries(Object.entries(state.bwp).map(([k, v]) => [k, v.Value.map((a) => a.Value)])) : null,
    snww: won ? state.snww : null,
    lw: won ? state.lw : null,
    twp: state.tptbr.length ? lists(state.twp) : null,
    ptbr: won ? [...removals(state)] : null,
    tptbr: state.tptbr.length ? state.tptbr : null,
    lcrp: state.lcrp.length ? state.lcrp : null,
    lctp: state.lctp.length ? state.lctp : null,
    torl: null,
    ebb: blocks ? state.ebb : null,
    esb: blocks ? lists(state.esb) : null,
    eb: blocks ? state.eb : null,
    es: blocks ? lists(state.es) : null,
    rs: rs ? { ...rs, rns: rs.rns.map((a) => a.Value) } : null,
    fs: fs ?? null,
    fstc: state.st === config.base ? null : state.fstc,
    rwsp: JSON.parse(state.rwsp) as Record<string, number> | null,
    ab: null, fb: null, pmt: null, wbn: null, wfg: null, ocr: null, mr: null,
  };
}
