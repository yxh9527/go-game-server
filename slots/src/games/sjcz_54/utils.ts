import type { SlotCommonResponse } from "../../proto/54";
import { config } from "./config";

/** 中奖格取并集，重叠线只移除一次；15 格可用一个位图表示。 */
export function removedPositions(wp: SlotCommonResponse["wp"]) {
  let mask = 0;
  for (const { Value } of Object.values(wp)) {
    for (const pos of Value) mask |= 1 << pos;
  }
  return mask;
}

/** 按每条线最长的连续匹配填入中奖位置和金额，返回乘倍前的总奖（分）。 */
export function evaluate(state: SlotCommonResponse, unit: number) {
  const { rl, wp, lw, lwm, wm } = state;
  let total = 0;
  let rates = "";
  for (let i = 0; i < config.lines.length; i++) {
    const line = config.lines[i];
    // 首轴没有百搭，夺宝既不付线奖也不能被替代。
    const symbol = rl[line[0]];
    if (symbol === config.scatter) continue;
    let end = 1;
    while (end < line.length) {
      const next = rl[line[end]];
      if (next !== symbol && next !== config.wild) break;
      end++;
    }
    if (end < 3) continue;
    const rate = config.payouts[symbol - 2][end - 3];
    const cents = rate * unit;
    const key = i + 1;
    wp[key] = { Value: line.slice(0, end) };
    lw[key] = cents / 100;
    lwm[key] = (cents * wm) / 100;
    rates += `${rates ? "," : ""}"${key}":${rate}.0`;
    total += cents;
  }
  if (rates) state.rwsp = `{${rates}}`;
  return total;
}

/** 以本把实际派彩相对原始投注的倍数确定展示级别，两个入参均为分。 */
export function winType(payout: number, bet: number) {
  const { mw, bw, mgw, smgw } = config.thresholds;
  if (payout >= smgw * bet) return 4;
  if (payout >= mgw * bet) return 3;
  if (payout >= bw * bet) return 2;
  return payout >= mw * bet ? 1 : -1;
}

/** 校验串金额从分还原，至少保留一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 盘面按行输出，中奖明细按线号顺序逐条附上原始投注和本把乘数。 */
export function hashResult(turn: number, { rl, wp, wm }: SlotCommonResponse, bet: number, win: number) {
  let text = `${turn}:`;
  for (let r = 0; r < 3; r++) {
    text += `${rl[r]};${rl[r + 3]};${rl[r + 6]};${rl[r + 9]};${rl[r + 12]}#`;
  }
  const stake = `MV#${decimal(bet)}#MT#${wm}#`;
  if (!win) return `${text}${stake}MG#0#`;
  for (const { Value } of Object.values(wp)) {
    text += `R#${rl[Value[0]]}#`;
    for (const pos of Value) text += `${Math.floor(pos / 3)}${pos % 3}`;
    text += `#${stake}`;
  }
  return `${text}MG#${decimal(win)}#`;
}

/** 有线奖时优先消除；没有线奖才按剩余免费次数切换阶段。 */
export function nextStage(free: boolean, won: boolean, hasSpins: boolean) {
  if (won) return free ? config.freeCascade : config.cascade;
  return hasSpins ? config.free : config.base;
}
