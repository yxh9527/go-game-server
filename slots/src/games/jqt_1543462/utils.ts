import type { RandomInt } from "../../core/baseLogic";
import type { SlotCommonResponse } from "../../proto/1543462";
import { config } from "./config";

// rl 只标识奖金格，图案上印的面额另以列优先顺序存为面额表下标。
export interface Board {
  rl: number[];
  faces: number[];
}

/** 按累计频数抽取下标，相同的相邻上界表示该档不会出现。 */
function pick(table: readonly number[], random: RandomInt) {
  const stop = random(table[table.length - 1]);
  return table.findIndex((limit) => stop < limit);
}

/** 先抽奖金所在的轴和位置，再生成每格图案；财富盘的非奖金格只能是空格。 */
export function rollBoard(fortune: boolean, random: RandomInt): Board {
  const layout = fortune ? config.fortune : config.normal;
  const columns = pick(layout.columns, random);
  const faces: number[] = [];
  const rl: number[] = [];
  for (let col = 0; col < 3; col++) {
    const mask = columns & (1 << col) ? pick(layout.masks[col], random) : 0;
    const height = col === 1 ? 4 : 3;
    for (let row = 0; row < height; row++) {
      if (mask & (1 << row)) {
        rl.push(config.prize);
        faces.push(pick(config.cashFaces, random));
      } else if (fortune) {
        rl.push(config.empty);
      } else if (row && rl[rl.length - 1] !== config.prize && random(1000) < config.stack[col]) {
        rl.push(rl[rl.length - 1]);
      } else {
        rl.push(pick(config.reels[col], random));
      }
    }
    if (height === 3) rl.push(config.padding);
  }
  return { rl, faces };
}

/** 返回奖金图案的印面金额（分），未集齐五格时也要显示。 */
export function faceCents(bet: number, face: number) {
  return (bet / 2) * config.cashHalves[face];
}

/** 按位置重建奖金符号明细；达到门槛才汇总整盘的现金奖（分）。 */
export function cashPrizes(state: SlotCommonResponse, faces: number[], bet: number) {
  let count = 0, total = 0, half = false;
  for (let p = 0; p < state.rl.length; p++) {
    if (state.rl[p] !== config.prize) continue;
    const face = faces[count];
    const cents = faceCents(bet, face);
    const halves = config.cashHalves[face];
    state.cpf[++count] = { p, bv: cents / 100, m: halves / 2 };
    total += cents;
    if (halves % 2) half = true;
  }
  const win = count >= config.cashMinimum ? total : 0;
  return { win, half: win > 0 && half };
}

/** 每线必须三轴匹配。首个非百搭决定符号，全百搭按自身最高值支付一次。 */
export function payLines(state: SlotCommonResponse, unit: number) {
  const rates: Record<number, number> = {};
  let total = 0;
  const { rl } = state;
  for (const [index, line] of config.lines.entries()) {
    const [a, b, c] = line;
    const kind = rl[a] || rl[b] || rl[c];
    const rate = config.payouts[kind];
    if (!rate || !line.every((p) => rl[p] === config.wild || rl[p] === kind)) continue;
    const cents = rate * unit;
    const key = index + 1;
    rates[key] = rate;
    state.wp[key] = { Value: [...line] };
    state.lw[key] = cents / 100;
    total += cents;
  }
  if (total) state.rwsp = JSON.stringify(rates).replace(/:(\d+)(?=[,}])/g, ":$1.0");
  return total;
}

/** 依据当把实付金额和锁定的原注确定中奖展示等级。 */
export function winTier(win: number, bet: number) {
  const { mw, bw, mgw, smgw } = config.thresholds;
  if (win >= smgw * bet) return 4;
  if (win >= mgw * bet) return 3;
  if (win >= bw * bet) return 2;
  return win >= mw * bet ? 1 : -1;
}

/** 校验串按行写盘面、按线号写坐标。派发半注图案时 MG 比原注多保留一位。 */
export function hashResult(state: SlotCommonResponse, turn: number, bet: number, win: number, half: boolean) {
  const { rl, wp } = state;
  let result = `${turn}:`;
  for (let i = 0; i < 4; i++) result += `${rl[i]};${rl[i + 4]};${rl[i + 8]}#`;
  const suffix = `MV#${(bet / 100).toFixed(1)}#MT#1#`;
  if (!state.rwsp) result += suffix;
  for (const { Value } of Object.values(wp)) {
    const [a, b, c] = Value;
    result += `R#${rl[a] || rl[b] || rl[c]}#0${a}1${b - 4}2${c - 8}#${suffix}`;
  }
  return `${result}MG#${win ? (win / 100).toFixed(half || win % 10 ? 2 : 1) : "0"}#`;
}
