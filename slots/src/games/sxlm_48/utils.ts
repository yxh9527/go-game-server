import type { RandomInt } from "../../core/baseLogic";
import type { SlotCommonResponse } from "../../proto/48";
import { config } from "./config";

// 每轴先决定是否、在哪一格出现夺宝，其余位置按该轴非夺宝权重抽取。
export function rollBoard(free: boolean, random: RandomInt): number[] {
  const reels = free ? config.weights.free : config.weights.base;
  const rl: number[] = [];
  for (const weights of reels) {
    const total = weights.reduce<number>((sum, w) => sum + w, 0);
    const sc = weights[config.scatter];
    const position = sc ? Math.floor(random(total) / sc) : -1;
    for (let row = 0; row < 3; row++) {
      if (position === row) {
        rl.push(config.scatter);
        continue;
      }
      let draw = random(total - sc);
      for (let i = 0; i < weights.length; i++) {
        if (i !== config.scatter && (draw -= weights[i]) < 0) {
          rl.push(i);
          break;
        }
      }
    }
  }
  return rl;
}

type Panel = Pick<SlotCommonResponse, "rl" | "wp" | "lw" | "nk" | "lwm" | "slw">;

interface Evaluation {
  panel: Panel;
  total: number;
  rates: Record<number, number> | null;
}

export function evaluate(rl: number[], unit: number): Evaluation {
  const panel: Panel = { rl, wp: {}, lw: {}, nk: {}, lwm: {}, slw: [] };
  const rates: Record<number, number> = {};
  let total = 0;
  for (const [index, line] of config.lines.entries()) {
    // 0/1 为单/双百搭，3/4、5/6 … 是同一图案的单/双版本。
    // 连续百搭前缀也可独立获奖，延长后只有更高赔付才取代它。
    let kind = 0,
      count = 0,
      best = 0,
      end = 0,
      winningCount = 0;
    for (let col = 0; col < line.length; col++) {
      const symbol = rl[line[col]];
      if (symbol === config.scatter) break;
      if (symbol > 2) {
        const current = (symbol - 1) >> 1;
        if (kind && kind !== current) break;
        kind = current;
      }
      count += symbol === 1 || (symbol > 2 && symbol % 2 === 0) ? 2 : 1;
      if (count < 3) continue;
      const rate = config.payouts[kind][count - 3];
      if (rate > best) {
        best = rate;
        end = col + 1;
        winningCount = count;
      }
    }
    if (!best) continue;
    const key = index + 1;
    rates[key] = best;
    panel.wp[key] = { Value: line.slice(0, end) };
    panel.nk[key] = winningCount;
    panel.lw[key] = (best * unit) / 100;
    total += best * unit;
  }
  panel.slw.push(total / 100);
  return { panel, total, rates: total ? rates : null };
}

export function multiply(board: Evaluation, unit: number) {
  for (const [line, rate] of Object.entries(board.rates!)) {
    board.panel.lwm[+line] = (rate * unit * config.multiplier) / 100;
  }
  board.panel.slw.push((board.total * config.multiplier) / 100);
}

function matrix(rl: number[]) {
  let result = "";
  for (let i = 0; i < 3; i++) {
    result += `${rl[i]};${rl[i + 3]};${rl[i + 6]};${rl[i + 9]};${rl[i + 12]}#`;
  }
  return result;
}

function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

export function hashResult(
  turn: number,
  bottom: Panel,
  top: Panel | undefined,
  bet: number,
  factor: number,
  win: number,
) {
  // 盘面按上、下排列，中奖明细则先下后上；行号按整个屏幕计算。
  let result = `${turn}:${top ? matrix(top.rl) : ""}${matrix(bottom.rl)}`;
  const suffix = `MV#${decimal(bet)}#MT#${factor}#`;
  if (!win) result += suffix;
  for (const panel of top ? [bottom, top] : [bottom]) {
    const offset = top && panel === bottom ? 3 : 0;
    for (const { Value } of Object.values(panel.wp)) {
      let symbol = 0,
        positions = "";
      for (const i of Value) {
        symbol ||= panel.rl[i];
        positions += `${Math.floor(i / 3)}${(i % 3) + offset}`;
      }
      result += `R#${symbol}#${positions}#${suffix}`;
    }
  }
  return `${result}MG#${win ? decimal(win) : "0"}#`;
}

export function historyPanel(panel: Panel) {
  const wins = panel.slw[0] > 0;
  return {
    rl: panel.rl,
    wp: wins
      ? Object.fromEntries(Object.entries(panel.wp).map(([key, list]) => [key, list.Value]))
      : null,
    lw: wins ? panel.lw : null,
    lwm: panel.slw.length > 1 ? panel.lwm : null,
    slw: panel.slw.length ? panel.slw : null,
    nk: wins ? panel.nk : null,
  };
}

export function historyDetail(state: SlotCommonResponse) {
  const { fs } = state;
  return {
    ...state,
    ...historyPanel(state),
    fs: fs
      ? { ...fs, ...historyPanel(fs), fsm: fs.fsm?.Value ?? null, as: fs.as?.Value ?? null }
      : null,
    fstc: state.st === config.free ? state.fstc : null,
    rwsp: JSON.parse(state.rwsp) as Record<string, Record<string, number> | null>,
    ab: null,
    crtw: 0,
    imw: false,
    pmt: null,
    fb: null,
    wbn: null,
    wfg: null,
    ocr: null,
    mr: null,
  };
}
