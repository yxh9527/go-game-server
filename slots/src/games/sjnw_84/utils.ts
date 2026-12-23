import type { RandomInt } from "../../core/baseLogic";
import type { SlotGameInfoResponse as State } from "../../proto/84";
import { config } from "./config";

/** 按轴权重取一个符号，已在可见区出现的百搭、夺宝在初转该轴不再抽取。 */
function symbol(weights: readonly number[], random: RandomInt, exclude = 0) {
  let total = 0;
  for (let i = 0; i < weights.length; i++) if (!(exclude & (1 << i))) total += weights[i];
  let n = random(total);
  for (let i = 0; i < weights.length; i++) {
    if (!(exclude & (1 << i)) && (n -= weights[i]) < 0) return i;
  }
  throw new RangeError("INVALID_RANDOM_INT");
}

/** 初转生成每轴的缓存格和三个可见格；消除只抽新补入的位置。 */
export function roll(free: boolean, removed: number, random: RandomInt) {
  const w = config.weights;
  const reels = free ? w.free : w.base;
  const top = free ? w.freeTop : w.baseTop;
  const refill = free ? w.freeCascade : w.cascade;
  const rl = new Array<number>(20);
  for (let col = 0; col < 5; col++) {
    const start = col * 4;
    if (removed) {
      let next = start;
      for (let i = start + 1; i < start + 4; i++) {
        if (removed & (1 << i)) rl[next++] = symbol(refill[col], random);
      }
    } else {
      rl[start] = symbol(top[col], random);
      let exclude = 0;
      for (let i = start + 1; i < start + 4; i++) {
        const id = symbol(reels[col], random, exclude);
        rl[i] = id;
        if (id === config.wild || id === config.scatter) exclude |= 1 << id;
      }
    }
  }
  return rl;
}

/** 多条线共享的位置只消除一次，位序同协议的列优先坐标。 */
export function removalMask(wp: State["wp"]) {
  let mask = 0;
  for (const key in wp) for (const pos of wp[key].Value) mask |= 1 << pos;
  return mask;
}

/** 将保留符号连同缓存格按原顺序落到底部，补位历史从最先落下的符号开始。 */
export function drop(previous: number[], rl: number[], removed: number) {
  const rns: State["rns"] = {};
  for (let col = 0; col < 5; col++) {
    const start = col * 4;
    let write = start + 3;
    for (let i = write; i >= start; i--) {
      if (!(removed & (1 << i))) rl[write--] = previous[i];
    }
    const added: number[] = [];
    while (write >= start) added.push(rl[write--]);
    rns[col] = { Value: added };
  }
  return rns;
}

/** 统计可见区夺宝；从左轴起逐线取最长匹配。分线奖金未乘连消倍率，派彩为分。 */
export function evaluate(rl: number[], unit: number, multiplier: number) {
  const wp: State["wp"] = {};
  const lw: State["lw"] = {};
  let total = 0, sc = 0, rates = "";
  for (let i = 0; i < rl.length; i++) if (i % 4 && rl[i] === config.scatter) sc++;
  for (let i = 0; i < config.lines.length; i++) {
    const line = config.lines[i];
    const id = rl[line[0]];
    if (id === config.scatter) continue;
    let count = 1;
    while (count < line.length && (rl[line[count]] === id || rl[line[count]] === config.wild)) count++;
    if (count < 3) continue;
    const rate = config.payouts[id - 2][count - 3];
    const key = i + 1;
    wp[key] = { Value: line.slice(0, count) };
    lw[key] = (rate * unit) / 100;
    rates += `${rates ? "," : ""}"${key}":${rate}.0`;
    total += rate * unit;
  }
  const payout = total * multiplier;
  const bet = unit * config.lines.length;
  const { mw, bw, mgw, smgw } = config.thresholds;
  const gwt = payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3 :
    payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
  return { wp, lw, sc, payout, bet, gwt, rwsp: rates ? `{${rates}}` : "" };
}

/** 历史金额以元显示，整元保留一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 校验串包括隐藏行；MT 固定为 1，连消倍率只体现在最终 MG 金额。 */
export function hashResult(rl: number[], wp: State["wp"], turn: number, bet: number, payout: number) {
  let text = `${turn}:`;
  for (let row = 0; row < 4; row++) {
    text += `${rl[row]};${rl[row + 4]};${rl[row + 8]};${rl[row + 12]};${rl[row + 16]}#`;
  }
  const suffix = `MV#${decimal(bet)}#MT#1#`;
  if (!payout) text += suffix;
  for (const key in wp) {
    const { Value } = wp[key];
    text += `R#${rl[Value[0]]}#`;
    for (const pos of Value) text += `${Math.floor(pos / 4)}${pos % 4}`;
    text += `#${suffix}`;
  }
  return `${text}MG#${payout ? decimal(payout) : "0"}#`;
}

/** 将 protobuf 列表包装还原为历史数组，空映射对应 null。 */
export function lists(map: State["wp"]) {
  const entries = Object.entries(map);
  return entries.length ? Object.fromEntries(entries.map(([k, v]) => [k, v.Value])) : null;
}
