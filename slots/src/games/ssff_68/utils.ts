import type { RandomInt } from "../../core/baseLogic";
import type { SlotCommonResponse } from "../../proto/68";
import { config } from "./config";

/** 从环形卷轴的随机停点开始，按列写入连续三个图案。 */
export function stopReel(rl: number[], strip: string, random: RandomInt) {
  const start = random(strip.length);
  for (let i = 0; i < 3; i++) rl.push(Number(strip[(start + i) % strip.length]));
}

/** 判断外轴三格是否是福鼠入场卷轴的一个窗口，包括跨尾首的停点。 */
function entryWindow(rl: number[], offset: number, strip: string) {
  for (let i = 0; i < strip.length; i++) {
    if (
      rl[offset] === Number(strip[i]) &&
      rl[offset + 1] === Number(strip[(i + 1) % strip.length]) &&
      rl[offset + 2] === Number(strip[(i + 2) % strip.length])
    ) return true;
  }
  return false;
}

/** 普通轴也能自然停出中列全百搭，不能仅靠这三格启动重新旋转。 */
export function isEntry(rl: number[]) {
  return rl[3] === config.wild && rl[4] === config.wild && rl[5] === config.wild &&
    entryWindow(rl, 0, config.entryReels[0]) && entryWindow(rl, 6, config.entryReels[1]);
}

/** 校验串按展示单位写金额，整数也保留一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 按线号判三连，累计整数分并同步记录协议线赔、坐标及逐行校验串。 */
export function evaluate(rl: number[], unit: number, turn: number) {
  const wp: SlotCommonResponse["wp"] = {};
  const lw: SlotCommonResponse["lw"] = {};
  const bet = config.lines.length * unit;
  const suffix = `MV#${decimal(bet)}#MT#1#`;
  let hashr = `${turn}:`;
  for (let i = 0; i < 3; i++) hashr += `${rl[i]};${rl[i + 3]};${rl[i + 6]}#`;
  let wilds = 0;
  for (const symbol of rl) if (symbol === config.wild) wilds++;
  let payout = 0;
  let rates = "";
  for (const [index, line] of config.lines.entries()) {
    const [a, b, c] = line;
    const symbol = rl[a] || rl[b] || rl[c];
    if ((rl[b] && rl[b] !== symbol) || (rl[c] && rl[c] !== symbol)) continue;
    // 九个百搭以总注的 1000 倍取代常规五条百搭线奖，均分到五条线。
    const rate = wilds === 9 ? config.maxWinMultiplier : config.payouts[symbol];
    const key = index + 1;
    wp[key] = { Value: [...line] };
    lw[key] = (unit * rate) / 100;
    payout += unit * rate;
    rates += `${rates ? "," : ""}"${key}":${rate}.0`;
    hashr += `R#${symbol}#0${a}1${b - 3}2${c - 6}#${suffix}`;
  }
  hashr += payout ? `MG#${decimal(payout)}#` : `${suffix}MG#0#`;
  const { mw, bw, mgw, smgw } = config.thresholds;
  const gwt = payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3 :
    payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
  return { bet, payout, wilds, wp, lw, hashr, gwt, rwsp: rates ? `{${rates}}` : "" };
}
