import type { RandomInt } from "../../core/baseLogic";
import type { SlotCommonResponse } from "../../proto/1623475";
import { config } from "./config";

export type Board = Pick<SlotCommonResponse, "rl" | "ttmrl" | "rns">;

/** 计算当前轴一次抽取的权重范围，同列多格共用。 */
function weightSum(weights: readonly number[]) {
  let total = 0;
  for (const weight of weights) total += weight;
  return total;
}

/** 按已抽取的权重偏移定位符号；首盘独立安排夺宝时跳过该符号。 */
function pick(weights: readonly number[], offset: number, skipScatter = false) {
  for (let i = 0; i < weights.length; i++) {
    if (skipScatter && i === config.scatter) continue;
    if ((offset -= weights[i]) < 0) return i;
  }
  throw new RangeError("INVALID_RANDOM_INT");
}

/** 新旋转抽取五列和顶轴，连消仅填补空位；列内从下向上落入的顺序即 rns。 */
export function roll(
  st: number,
  previous: SlotCommonResponse | undefined,
  random: RandomInt,
  stopped?: Pick<Board, "rl" | "ttmrl">,
): Board {
  const free = st === config.free || st === config.freeCascade;
  const falling = st === config.cascade || st === config.freeCascade;
  const weights = config.weights[st as keyof typeof config.weights];
  const top = free ? config.freeTopWeights : config.topWeights;
  const ttmrl = falling ? previous!.ttmrl : (stopped?.ttmrl ?? []);
  const topTotal = falling || stopped ? 0 : weightSum(top);
  const rl = new Array<number>(20);
  const rns: Board["rns"] = {};
  let removed = 0;
  if (falling) {
    for (const { Value } of Object.values(previous!.wp)) {
      for (const pos of Value) removed |= 1 << pos;
    }
  }
  for (let col = 0; col < 5; col++) {
    if (topTotal) ttmrl.push(config.top[pick(top, random(topTotal))]);
    const start = col * 4;
    let dest = start + 3;
    if (falling) {
      for (let i = dest; i >= start; i--) {
        if (!(removed & (1 << i))) rl[dest--] = previous!.rl[i];
      }
    }
    if (dest < start) continue;
    // 新盘先按四格的边际频率一次决定夺宝位置。补位则逐格抽取，不清掉原有夺宝。
    const reel = weights[col];
    const total = stopped ? 0 : weightSum(reel);
    const sc = falling || stopped ? 0 : reel[config.scatter];
    const scatterRow = sc ? Math.floor(random(total) / sc) : -1;
    for (; dest >= start; dest--) {
      rl[dest] = stopped
        ? stopped.rl[dest]
        : dest - start === scatterRow
          ? config.scatter
          : pick(reel, random(total - sc), sc > 0);
      if (falling) (rns[col] ??= { Value: [] }).Value.push(rl[dest]);
    }
  }
  return { rl, rns, ttmrl };
}

/** 按首列每种普通符号分别求连续列数和路数，百搭可同时参与不同奖。金额为分。 */
export function evaluate(rl: number[], unit: number) {
  const wp: SlotCommonResponse["wp"] = {};
  const lw: SlotCommonResponse["lw"] = {};
  const snww: SlotCommonResponse["snww"] = {};
  const rates: Record<number, number> = {};
  let total = 0,
    sc = 0,
    seen = 0;
  const columns = [false, false, false, false, false];
  for (let i = 0; i < rl.length; i++) {
    if (rl[i] === config.scatter) sc++;
    if (rl[i] === config.anubis) columns[i >> 2] = true;
  }
  for (let i = 0; i < 4; i++) {
    const id = rl[i];
    if (id < config.anubis || seen & (1 << id)) continue;
    seen |= 1 << id;
    let ways = 1,
      col = 0;
    const positions: number[] = [];
    for (; col < 5; col++) {
      const before = positions.length;
      for (let j = col * 4; j < col * 4 + 4; j++) {
        if (rl[j] === id || rl[j] === config.wild) positions.push(j);
      }
      if (positions.length === before) break;
      ways *= positions.length - before;
    }
    if (col < 3) continue;
    const rate = config.payouts[id][col - 3];
    const amount = unit * ways * rate;
    total += amount;
    wp[id] = { Value: positions };
    snww[id] = ways;
    lw[id] = amount / 100;
    rates[id] = rate;
  }
  const rwsp = total ? JSON.stringify(rates).replace(/:(\d+)(?=[,}])/g, ":$1.0") : "null";
  return { wp, lw, snww, rwsp, total, sc, columns };
}

/** 按本次到账与基础投注的整数分比值确定展示等级，连消中间把不提前报奖。 */
export function winTier(payout: number, bet: number) {
  const { mw, bw, mgw, smgw } = config.thresholds;
  if (payout >= bet * smgw) return 4;
  if (payout >= bet * mgw) return 3;
  if (payout >= bet * bw) return 2;
  return payout >= bet * mw ? 1 : -1;
}

/** 金额从分转换成校验串的十进制文本，整元仍保留一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 盘面按行展示，中奖坐标按符号 ID、列、行排序；MG 只计本把实际入账。 */
export function hashResult({ rl, wp, gm, fstc }: SlotCommonResponse, bet: number, payout: number) {
  const turn =
    (fstc[config.cascade] ?? 0) + (fstc[config.free] ?? 0) + (fstc[config.freeCascade] ?? 0);
  let result = `${turn}:`;
  for (let i = 0; i < 4; i++) {
    result += `${rl[i]};${rl[i + 4]};${rl[i + 8]};${rl[i + 12]};${rl[i + 16]}#`;
  }
  const suffix = `MV#${decimal(bet)}#MT#${gm || 1}#`;
  const wins = Object.entries(wp);
  if (!wins.length) result += suffix;
  for (const [id, { Value }] of wins) {
    result += `R#${id}#`;
    for (const pos of Value) result += `${pos >> 2}${pos % 4}`;
    result += `#${suffix}`;
  }
  return `${result}MG#${payout ? decimal(payout) : "0"}#`;
}

/** 历史用普通数组，不保留 protobuf 的 Int32List 包装；空表显示为 null。 */
export function lists(map: SlotCommonResponse["wp"]) {
  const entries = Object.entries(map);
  return entries.length ? Object.fromEntries(entries.map(([k, v]) => [k, v.Value])) : null;
}
