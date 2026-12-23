import type { RandomInt } from "../../core/baseLogic";
import type { ProsperFtreeFreeSpin as Bonus, SlotCommonResponse as Spin } from "../../proto/1312883";
import { config } from "./config";

const stride = config.rows + 1;
export type Draw = (position: number) => number;

/** 使用服务层的整数随机源按频数抽取符号编号。 */
export function pick(weights: readonly number[], random: RandomInt) {
  let total = 0;
  for (const weight of weights) total += weight;
  let ticket = random(total);
  for (let i = 0; i < weights.length; i++) if ((ticket -= weights[i]) < 0) return i;
  throw new RangeError("INVALID_RANDOM");
}

/** 共享百搭只消除一次；每轴隐藏的顶格也会落入可见区，补位按从上到下记录。 */
export function drop(previous: Spin, draw: Draw) {
  let removed = 0;
  for (const key in previous.wp) {
    for (const pos of previous.wp[+key].Value) removed |= 1 << pos;
  }
  const rl = new Array<number>(config.reels * stride);
  const rns: Spin["rns"] = [];
  for (let start = 0; start < rl.length; start += stride) {
    let dest = start + stride;
    for (let pos = dest - 1; pos >= start; pos--) {
      if (!(removed & (1 << pos))) rl[--dest] = previous.rl[pos];
    }
    const Value: number[] = [];
    for (let pos = start; pos < dest; pos++) Value.push(rl[pos] = draw(pos));
    rns.push({ Value });
  }
  return { rl, rns };
}

/** 主盘按首轴图案判最长连续轴，逐轴相乘得到路数；lw 不含连消倍数。返回基础奖（分）。 */
export function evaluate(state: Spin, unit: number, drawFace: Draw) {
  const { rl, wp, lw } = state;
  let candidates = 0;
  for (let i = 1; i < stride; i++) candidates |= 1 << rl[i];
  const rates: Record<number, number> = {};
  let total = 0;
  for (let symbol = 2; symbol < config.payouts.length; symbol++) {
    if (!(candidates & (1 << symbol))) continue;
    const positions: number[] = [];
    let ways = 1, col = 0;
    for (; col < config.reels; col++) {
      const before = positions.length;
      for (let pos = col * stride + 1; pos < (col + 1) * stride; pos++) {
        if (rl[pos] === symbol || rl[pos] === config.wild) positions.push(pos);
      }
      if (positions.length === before) break;
      ways *= positions.length - before;
    }
    if (col < 3) continue;
    const rate = config.payouts[symbol][col - 3];
    const win = unit * ways * rate;
    wp[symbol] = { Value: positions };
    lw[symbol] = win / 100;
    rates[symbol] = rate;
    total += win;
  }
  const scatters: number[] = [];
  for (let col = 0; col < config.reels; col++) {
    for (let row = 0; row < config.rows; row++) {
      if (rl[col * stride + row + 1] === config.scatter) scatters.push(col * config.rows + row);
    }
  }
  state.sc = scatters.length;
  if (total) {
    state.rwsp = JSON.stringify(rates).replace(/:(\d+)(?=[,}])/g, ":$1.0");
    state.nst = config.cascade;
  } else if (state.sc >= config.trigger) {
    // 连消结束才转换；奖金盘没有隐藏行，位置需要压缩为每轴四格。
    for (const pos of scatters) state.sps[pos] = { Value: [...config.faces[drawFace(pos)]] };
    state.fs = {
      s: config.freeSpins, ts: config.freeSpins, aw: 0, ctw: 0,
      bts: {}, abts: state.sps, ntsp: [], gtsp: [], lntsp: {},
    };
    state.nst = config.free;
  } else state.nst = config.base;
  return total;
}

/** 只抽空格，锁定符号来自上把；orl 保留合并前的图案，bts 只记录本把新落的原生面。 */
export function rollBonus(locked: Bonus["abts"] | number[], draw: Draw) {
  const orl = new Array<number>(config.reels * config.rows);
  const bts: Bonus["bts"] = {};
  for (let pos = 0; pos < orl.length; pos++) {
    const held = Array.isArray(locked) ? locked[pos] : locked[pos]?.Value[0];
    if (held !== undefined && held !== -1) {
      orl[pos] = held;
      continue;
    }
    const face = config.faces[draw(pos)];
    orl[pos] = face[0];
    if (face[0] !== -1) bts[pos] = { Value: [...face] };
  }
  return { orl, bts };
}

/** 按落盘顺序合并红包。合并当把保留动画坐标，下把只沿用不足一组的余项。 */
export function bonusLayout(orl: number[], bts: Bonus["bts"], prior: Pick<Bonus, "ntsp" | "gtsp">) {
  const ntsp = prior.ntsp.slice(prior.ntsp.length - prior.ntsp.length % config.merge);
  const gtsp = prior.gtsp.slice();
  let landed = false, reds = 0;
  for (const key in bts) {
    landed = true;
    const type = bts[+key].Value[0];
    if (type === config.gold) gtsp.push(+key);
    if (type === config.red) {
      ntsp.push(+key);
      reds++;
    }
  }
  const rl = ntsp.length >= config.merge ? orl.slice() : orl;
  const merges: Record<number, number[]> = {};
  for (let end = config.merge; end <= ntsp.length; end += config.merge) {
    const target = ntsp[end - 1];
    const group = merges[target] = ntsp.slice(end - config.merge, end);
    for (const pos of group) {
      if (bts[pos]) reds--;
      rl[pos] = -1;
    }
    rl[target] = config.gold;
    gtsp.push(target);
  }
  return { rl, ntsp, gtsp, merges, increment: gtsp.length + reds, landed };
}

/** 任一新格都会重置三次机会，否则消耗一次。 */
export function remaining(landed: boolean, previous: number) {
  return landed ? config.freeSpins : previous - 1;
}

/** 先合并三格旧面值，再让金红包和本把未合并的普通红包为全盘加点，最后一把才派彩。 */
export function advanceBonus(state: Spin, prior: Bonus, bts: Bonus["bts"], bet: number) {
  const { rl, ntsp, gtsp, merges, increment, landed } = bonusLayout(state.orl, bts, prior);
  const lntsp: Bonus["lntsp"] = {};
  const abts = { ...prior.abts, ...bts };
  for (const key in merges) {
    let sum = 0;
    for (const pos of merges[+key]) {
      sum += abts[pos].Value[1];
      delete abts[pos];
    }
    abts[+key] = lntsp[+key] = { Value: [config.gold, sum] };
  }
  let points = 0;
  for (const key in abts) {
    const [kind, value] = abts[+key].Value;
    if (increment) abts[+key] = { Value: [kind, value + increment] };
    points += value + increment;
  }
  const s = remaining(landed, prior.s);
  const payout = s ? 0 : points * bet;
  state.fs = { s, ts: prior.ts, aw: payout / 100, ctw: points, bts, abts, ntsp, gtsp, lntsp };
  state.rl = rl;
  state.nst = s ? config.free : config.base;
  return payout;
}

/** 校验串中的整元也保留一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 协议校验串固定按四格步长取前 24 格和编码原始坐标，不使用主盘五格判奖步长。 */
export function hashResult({ rl, wp }: Spin, turn: number, bet: number, payout: number) {
  let result = `${turn}:`;
  for (let i = 0; i < config.rows; i++) {
    result += `${rl[i]};${rl[i+4]};${rl[i+8]};${rl[i+12]};${rl[i+16]};${rl[i+20]}#`;
  }
  const suffix = `MV#${decimal(bet)}#MT#1#`;
  let win = false;
  for (const key in wp) {
    win = true;
    result += `R#${key}#`;
    for (const pos of wp[+key].Value) result += `${Math.floor(pos / 4)}${pos % 4}`;
    result += `#${suffix}`;
  }
  if (!win) result += suffix;
  return `${result}MG#${payout ? decimal(payout) : "0"}#`;
}

/** 将 protobuf 列表包装映射为历史接口的数字数组。 */
function lists(map: Spin["wp"]) {
  const result: Record<number, number[]> = {};
  for (const key in map) result[+key] = map[+key].Value;
  return result;
}

/** 只投影已结算字段；历史独有的路数由未乘倍的单项金额和单路金额相除得到。 */
export function historyDetail(state: Spin) {
  const { fs, rwsp, lw, rns } = state;
  const rates: Record<number, number> | null = rwsp ? JSON.parse(rwsp) : null;
  const snww: Record<number, number> = {};
  if (rates) {
    const unit = Math.round(state.cs * 100) * state.ml;
    for (const key in rates) snww[+key] = Math.round(lw[+key] * 100) / (unit * rates[+key]);
  }
  return {
    ...state,
    wp: rates ? lists(state.wp) : null, lw: rates ? lw : null, snww: rates ? snww : null, rwsp: rates,
    orl: state.orl.length ? state.orl : null,
    sps: state.st !== config.free && fs ? lists(state.sps) : null,
    rns: rns.length ? rns.map((col) => col.Value) : null,
    fstc: state.st === config.base ? null : state.fstc,
    fs: fs ? {
      ...fs, bts: lists(fs.bts), abts: lists(fs.abts),
      lntsp: Object.keys(fs.lntsp).length ? lists(fs.lntsp) : null,
    } : null,
    pmt: null, ab: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
  };
}
