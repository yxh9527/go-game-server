import type { RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse, WaysOfQilinRespin, type Int32List } from "../../proto/106";
import { config } from "./config";

export type Board = Pick<SlotCommonResponse, "orl" | "ebb" | "rs"> & {
  face: (position: number) => number;
};
type Panel = Pick<SlotCommonResponse, "rl" | "orl" | "eb" | "ebb" | "es" | "ptbr" | "rs">;

/** 在指定起点后的整数权重中抽取下标，受限大块跳过百搭和夺宝。 */
function pick(weights: readonly number[], random: RandomInt, start = 0) {
  let total = 0;
  for (let i = start; i < weights.length; i++) total += weights[i];
  let draw = random(total);
  for (let i = start; i < weights.length; i++) if ((draw -= weights[i]) < 0) return i;
  throw new RangeError("INVALID_RANDOM_DRAW");
}

/** 先选中间四轴的符号尺寸，再生成符号和银框。每个大块占一个路位。 */
export function roll(free: boolean, random: RandomInt): Board {
  const reels = config.weights[free ? config.free : config.base];
  const orl: number[] = [];
  const ebb: Board["ebb"] = {};
  let key = 0;
  for (const [col, weights] of reels.entries()) {
    const layout = col === 0 || col === 5 ? "111111"
      : String(config.layouts[pick(col === 1 || col === 4 ? config.outer : config.inner, random)]);
    let scatter = false;
    for (const digit of layout) {
      const size = Number(digit);
      const fp = orl.length;
      const symbol = pick(weights, random, size > 1 ? 2 : 0);
      const value = scatter && symbol === config.scatter ? pick(weights, random, 2) : symbol;
      if (value === config.scatter) scatter = true;
      if (size > 1) {
        const silver = random(free ? 3793 : 74371) < (free ? 1438 : 36974);
        ebb[++key] = { fp, lp: fp + size - 1, bt: silver ? 1 : 2, ls: silver ? 2 : 1 };
      }
      for (let i = 0; i < size; i++) orl.push(value);
    }
  }
  return { orl, ebb, face: () => pick(config.scatterFaces, random) };
}

/** 按前一把的消除位置下落，只有新增格和银框换符需要抽取新符号。 */
export function tumble(prior: Panel, draw: (position: number, transform: boolean) => number) {
  const orl = new Array<number>(36);
  const ebb: Board["ebb"] = {};
  const rs = WaysOfQilinRespin.create();
  rs.rc = (prior.rs?.rc ?? 0) + 1;
  const removed = new Set(prior.ptbr);
  const destination = new Array<number>(36);
  for (let top = 0; top < 36; top += 6) {
    let to = top + 6;
    for (let i = to - 1; i >= top; i--) {
      if (removed.has(i)) continue;
      destination[i] = --to;
      orl[to] = prior.rl[i];
    }
    const fresh: number[] = [];
    for (let i = top; i < to; i++) fresh.push(orl[i] = draw(i, false));
    rs.rns.push({ Value: fresh });
  }
  for (const [id, before] of Object.entries(prior.ebb)) {
    const k = +id;
    const after = prior.eb[k];
    if (!after) {
      if (before.bt === 1) {
        // 已爆开的金框在旧坐标记账，拆开的百搭随单格下落。
        rs.bweb[k] = { ...before, ls: 0 };
        rs.esst[k] = { os: prior.orl[before.fp], ns: config.wild };
      }
      continue;
    }
    const fp = destination[after.fp], lp = destination[after.lp];
    ebb[k] = { ...after, fp, lp };
    if (fp !== after.fp) {
      const op = prior.es[k].Value;
      rs.espt[k] = { op, np: op.map(p => p + fp - after.fp) };
    }
    if (before.ls !== after.ls) {
      const ns = draw(fp, true);
      rs.esst[k] = { os: prior.orl[before.fp], ns };
      orl.fill(ns, fp, lp + 1);
    }
  }
  return { orl, ebb, rs };
}

/** 生成连消所需的新符号，补落不再创建大块。 */
export function refill(previous: SlotCommonResponse, random: RandomInt): Board {
  const reels = config.weights[previous.nst === config.cascade ? config.cascade : config.freeCascade];
  return {
    ...tumble(previous, (i, transform) => transform
      ? pick(config.transform, random) + 2 : pick(reels[Math.floor(i / 6)], random)),
    face: () => pick(config.scatterFaces, random),
  };
}

/** 将块展开为格坐标，分别保存判奖前后的框状态，普通块中奖时整体消除。 */
function indexBlocks(state: SlotCommonResponse) {
  const keys = new Array<number>(36);
  state.nowpr = [6, 6, 6, 6, 6, 6];
  for (const [id, block] of Object.entries(state.ebb)) {
    const { fp, lp } = block;
    const positions: number[] = [];
    for (let i = fp; i <= lp; i++) {
      positions.push(i);
      keys[i] = +id;
    }
    state.esb[+id] = state.es[+id] = { Value: positions };
    state.eb[+id] = block;
    state.nowpr[Math.floor(fp / 6)] -= lp - fp;
  }
  state.now = state.nowpr.reduce((a, b) => a * b, 1);
  return keys;
}

/** 依中奖符号顺序处理去重后的格子。银框降一层，金框在本把展示为百搭。 */
function removeWins(state: SlotCommonResponse, keys: number[]) {
  const seen = new Set<number>();
  for (const { Value } of Object.values(state.wp)) {
    for (const pos of Value) {
      if (seen.has(pos)) continue;
      seen.add(pos);
      const key = keys[pos], block = state.ebb[key];
      if (!block || block.bt === 2) state.ptbr.push(pos);
      if (!block || pos !== block.fp) continue;
      if (block.bt === 1 && block.ls === 2) {
        state.eb[key] = { ...block, ls: 1 };
        continue;
      }
      delete state.eb[key];
      delete state.es[key];
      if (block.bt === 1) {
        if (state.rl === state.orl) state.rl = state.orl.slice();
        state.rl.fill(config.wild, block.fp, block.lp + 1);
      }
    }
  }
}

/** 按首轴符号从左向右统计连续轴和路数，返回升倍前的整数分及协议盘面。 */
export function evaluate(board: Omit<Board, "face">, unit: number) {
  const state = SlotCommonResponse.create();
  state.orl = state.rl = board.orl;
  state.ebb = board.ebb;
  if (board.rs) state.rs = board.rs;
  const keys = indexBlocks(state);
  const kinds = new Set<number>();
  for (let i = 0; i < 36; i++) {
    const symbol = board.orl[i];
    if (symbol === config.scatter) state.sc++;
    else if (i < 6) kinds.add(symbol);
  }
  const rates: Record<number, number> = {};
  let raw = 0;
  for (const symbol of kinds) {
    const groups: Int32List[] = [];
    let ways = 1, col = 0;
    for (; col < 6; col++) {
      const start = groups.length;
      for (let pos = col * 6; pos < col * 6 + 6; pos++) {
        const key = keys[pos];
        if (board.orl[pos] === symbol || board.orl[pos] === config.wild) {
          groups.push(key ? state.esb[key] : { Value: [pos] });
        }
        if (key) pos = state.ebb[key].lp;
      }
      if (groups.length === start) break;
      ways *= groups.length - start;
    }
    if (col < 3) continue;
    const rate = config.payouts[symbol - 2][col - 3];
    rates[symbol] = rate;
    state.snww[symbol] = ways;
    state.bwp[symbol] = { Value: groups };
    state.wp[symbol] = { Value: groups.flatMap(g => g.Value) };
    const win = rate * unit * ways;
    state.lw[symbol] = win / 100;
    raw += win;
  }
  if (raw) removeWins(state, keys);
  state.rwsp = raw ? JSON.stringify(rates).replace(/:(\d+)/g, ":$1.0") : "";
  return { state, raw };
}

/** 校验串金额至少保留一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 展示盘按行写出，中奖坐标按列、行成对输出，免费倍数已经计入 MG。 */
export function hashResult(turn: number, { rl, wp }: SlotCommonResponse, bet: number, payout: number) {
  let text = `${turn}:`;
  for (let i = 0; i < 6; i++) {
    text += `${rl[i]};${rl[i+6]};${rl[i+12]};${rl[i+18]};${rl[i+24]};${rl[i+30]}#`;
  }
  const suffix = `MV#${decimal(bet)}#MT#1#`;
  if (!payout) text += suffix;
  for (const [symbol, { Value }] of Object.entries(wp)) {
    text += `R#${symbol}#`;
    for (const pos of Value) text += `${Math.floor(pos / 6)}${pos % 6}`;
    text += `#${suffix}`;
  }
  return `${text}MG#${payout ? decimal(payout) : "0"}#`;
}

/** 将 protobuf 的列表包装转换成历史接口使用的数组。 */
function lists(map: SlotCommonResponse["wp"]) {
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [k, v.Value]));
}

/** 区分未出现过块的 null 和本把刚消尽时的空对象。 */
export function historyPanel(state: SlotCommonResponse) {
  const { rl, orl, now, nowpr, ebb, eb, sc, ptbr, wp, snww, lw, rs } = state;
  const blocks = Object.keys(ebb).length > 0;
  const win = ptbr.length > 0;
  return {
    rl, orl, now, nowpr, sc,
    ebb: blocks ? ebb : null, eb: blocks ? eb : null,
    esb: blocks ? lists(state.esb) : null, es: blocks ? lists(state.es) : null,
    ptbr: win ? ptbr : null, wp: win ? lists(wp) : null,
    lw: win ? lw : null, snww: win ? snww : null,
    bwp: win ? Object.fromEntries(Object.entries(state.bwp).map(([k, v]) =>
      [k, v.Value.map(group => group.Value)])) : null,
    rwsp: state.rwsp ? JSON.parse(state.rwsp) as Record<number, number> : null,
    rs: rs ? { ...rs, rns: rs.rns.map(row => row.Value) } : null,
  };
}
