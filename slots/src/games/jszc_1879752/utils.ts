import type { RandomInt } from "../../core/baseLogic";
import type { SlotGameInfoResponse } from "../../proto/1879752";
import { config } from "./config";

const ordinaryCount = config.paidCount - config.featureCount;

/** 按非负整数频数抽取下标。 */
function pick(weights: readonly number[], random: RandomInt) {
  let draw = random(weights.reduce((sum, n) => sum + n, 0));
  for (let i = 0; i < weights.length; i++) if ((draw -= weights[i]) < 0) return i;
  throw new RangeError("INVALID_RANDOM_DRAW");
}

/** 生成普通停轴，保留外轴不可见的第四格。 */
function ordinary(random: RandomInt) {
  const { left, middle, right, extra } = config.weights;
  const stacked = random(ordinaryCount) < config.stackedCount;
  const extended = random(ordinaryCount) < config.extraRowCount;
  const rl: number[] = [];
  for (let i = 0; i < 3; i++) rl.push(pick(left, random));
  rl.push(extended ? pick(extra, random) : config.pad);
  for (let i = 0; i < 4; i++) rl.push(stacked ? config.wild : pick(middle, random));
  for (let i = 0; i < 3; i++) rl.push(pick(right, random));
  rl.push(extended ? pick(extra, random) : config.pad);
  return rl;
}

/** 从未落符的位置中等概率取走一个位置。 */
function take(positions: number[], random: RandomInt) {
  const index = random(positions.length);
  const pos = positions[index];
  positions[index] = positions[positions.length - 1];
  positions.pop();
  return pos;
}

/** 一次抽取本局各把原始停轴；模式只向空格加符号，未填满时以原盘再停一次。 */
export function rollSymbols(random: RandomInt): number[][] {
  const draw = random(config.paidCount);
  if (draw >= config.featureCount) return [ordinary(random)];
  let index = 0, offset = draw;
  while (offset >= config.featureShapes[index][3]) offset -= config.featureShapes[index++][3];
  const [symbol, outerBlanks, middleBlanks] = config.featureShapes[index];
  const outer = [...config.outer], middle = [...config.middle];
  for (let i = 0; i < outerBlanks; i++) take(outer, random);
  for (let i = 0; i < middleBlanks; i++) take(middle, random);
  const positions: number[] = [...outer, ...middle];
  const rl = new Array<number>(12).fill(config.blank);
  rl[3] = rl[11] = config.pad;
  const stops: number[][] = [];
  let add = Math.max(1, positions.length - pick(config.weights.remaining, random));
  while (positions.length) {
    for (let i = 0; i < add; i++) {
      const pos = take(positions, random);
      rl[pos] = pos >= 4 && pos <= 7 ? config.wild : symbol;
    }
    stops.push(positions.length ? rl.slice() : rl);
    if (positions.length) add = Math.min(positions.length, pick(config.weights.additions, random));
  }
  if (outerBlanks || middleBlanks) stops.push(rl);
  return stops;
}

/** 四个百搭必须全部在中轴。 */
export function stacked(rl: number[]) {
  return config.middle.every((pos) => rl[pos] === config.wild);
}

/** 历史校验串的金额至少保留一位小数，输入为分。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 判定十条固定线；各线先记录原赔，模式中途只展示线奖，末把一次性派彩。 */
export function evaluate(state: SlotGameInfoResponse, unit: number, turn: number) {
  const { rl, wp, lw, itff, ifsw } = state;
  const bet = unit * config.lines.length;
  const rates: Record<number, number> = {};
  let total = 0;
  for (const [index, line] of config.lines.entries()) {
    const [a, b, c] = line;
    const symbol = rl[a] || rl[b] || rl[c];
    if (symbol === config.blank || line.some((p) => rl[p] !== config.wild && rl[p] !== symbol)) continue;
    const key = index + 1;
    const rate = config.payouts[symbol];
    rates[key] = rate;
    wp[key] = { Value: [...line] };
    lw[key] = (unit * rate) / 100;
    total += unit * rate;
  }
  state.gm = !itff && ifsw && total ? config.multiplier : 0;
  const payout = itff ? 0 : total * (state.gm || 1);
  const { mw, bw, mgw, smgw } = config.thresholds;
  state.gwt = payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3 : payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
  state.imw = payout === bet * config.maxWinMultiplier;
  state.rwsp = total ? JSON.stringify(rates).replace(/:(\d+)(?=[,}])/g, ":$1.0") : "null";
  let hash = `${turn}:`;
  for (let row = 0; row < 4; row++) hash += `${rl[row]};${rl[4 + row]};${rl[8 + row]}#`;
  const suffix = `MV#${decimal(bet)}#MT#${state.gm}#`;
  if (!total) hash += suffix;
  for (const { Value: [a, b, c] } of Object.values(wp)) {
    hash += `R#${rl[a] || rl[b] || rl[c]}#0${a}1${b - 4}2${c - 8}#${suffix}`;
  }
  state.hashr = `${hash}MG#${payout ? decimal(payout) : "0"}#`;
  return payout;
}
