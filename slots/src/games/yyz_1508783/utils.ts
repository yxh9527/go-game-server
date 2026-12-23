import type { RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse as Spin, type UltraWinBlock, type WildApe3258Respin } from "../../proto/1508783";
import { config, type Stage } from "./config";

export interface Tile {
  symbol: number;
  size: number;
  gold: boolean;
}

/** 按频数选择编号，随机源由整局服务注入。 */
function sample(weights: readonly number[], random: RandomInt) {
  let sum = 0;
  for (const weight of weights) sum += weight;
  let draw = random(sum);
  for (let i = 0; i < weights.length; i++) if ((draw -= weights[i]) < 0) return i;
  throw new RangeError("INVALID_RANDOM_DRAW");
}

/** 只生成本列空位需要的图案。原生百搭为单格，夺宝至多两格，二者都没有金框。 */
export function roll(st: Stage, column: number, count: number, random: RandomInt) {
  const reel = config.reels[st][column];
  const tiles: Tile[] = [];
  while (count > 0) {
    const symbol = sample(reel.symbols, random);
    let size = 1;
    if (symbol !== config.wild && count > 1 && reel.sizes.length) {
      size += sample(reel.sizes[count - 2], random);
      if (symbol === config.scatter && size > 2) size = 2;
    }
    const gold = symbol > config.scatter && reel.gold > 0 && random(1000) < reel.gold;
    tiles.push({ symbol, size, gold });
    count -= size;
  }
  return tiles;
}

/** 展开块的列内闭区间，协议同时需要起止位置和逐格列表。 */
function positions({ fp, lp }: UltraWinBlock) {
  const Value: number[] = [];
  for (let i = fp; i <= lp; i++) Value.push(i);
  return { Value };
}

/** 从原图案和占格信息生成判奖前盘面。金框变换及消除只修改结算后的副本。 */
export function panel(orl: number[], ebb: Spin["ebb"], rs?: WildApe3258Respin) {
  const state = Spin.create();
  state.orl = orl;
  state.rl = orl.slice();
  state.ebb = ebb;
  state.eb = { ...ebb };
  state.rs = rs;
  for (const key in ebb) state.esb[key] = positions(ebb[key]);
  state.es = { ...state.esb };
  return state;
}

/** 从下向上压实未消除图案，记录原块位移和已破金框。固定百搭不随列移动。 */
function collapse(previous: Spin, orl: number[], ebb: Spin["ebb"], rs: WildApe3258Respin) {
  const moved: number[] = [];
  const removed = new Set(previous.ptbr);
  for (const col of config.columns) {
    let end = col.length;
    for (let i = end - 1; i >= 0; i--) {
      const op = col[i];
      if (removed.has(op)) continue;
      const np = col[--end];
      moved[op] = np;
      orl[np] = previous.rl[op];
    }
  }
  let maxId = 0;
  for (const key in previous.eb) {
    const block = previous.eb[key];
    const before = previous.ebb[key];
    if (before.bt === config.gold && block.bt === config.normal) rs.bweb[key] = { ...before, ls: 0 };
    const fp = moved[block.fp] ?? block.fp;
    const lp = moved[block.lp] ?? block.lp;
    if (fp !== block.fp) {
      ebb[key] = { ...block, fp, lp };
      rs.espt[key] = { op: previous.es[key].Value, np: positions(ebb[key]).Value };
    } else ebb[key] = block;
    maxId = Math.max(maxId, +key);
  }
  return maxId;
}

/** 整盘或补落均先编多格块，再编固定块、单格金框。连消从幸存块最大编号继续。 */
export function assemble(active: boolean, draw: (column: number, count: number) => Tile[], previous?: Spin) {
  const orl = new Array<number>(36);
  const ebb: Spin["ebb"] = {};
  const singles: UltraWinBlock[] = [];
  let rs: WildApe3258Respin | undefined;
  let id = 0;
  if (previous) {
    rs = { esst: {}, espt: {}, bweb: {}, rns: [], eb: {}, es: {} };
    id = collapse(previous, orl, ebb, rs);
  }
  const add = (block: UltraWinBlock) => {
    ebb[++id] = block;
    if (rs) {
      rs.eb[id] = block;
      rs.es[id] = positions(block);
    }
  };
  for (const [column, col] of config.columns.entries()) {
    let count = 0;
    while (count < col.length && orl[col[count]] === undefined) count++;
    const fresh: number[] = [];
    if (rs) rs.rns.push({ Value: fresh });
    if (!count) continue;
    let cursor = 0;
    for (const { symbol, size, gold } of draw(column, count)) {
      const fp = col[cursor];
      for (let i = 0; i < size; i++) {
        orl[col[cursor++]] = symbol;
        if (rs) fresh.push(symbol);
      }
      if (size === 1 && !gold) continue;
      const block = { fp, lp: col[cursor - 1], bt: gold ? config.gold : config.normal, ls: 1 };
      if (size === 1) singles.push(block);
      else add(block);
    }
  }
  for (const fp of config.ape) {
    orl[fp] = orl[fp + 1] = active ? config.wild : config.locked;
    if (!previous) add({ fp, lp: fp + 1, bt: config.normal, ls: 1 });
  }
  for (const block of singles) add(block);
  return panel(orl, ebb, rs);
}

/** 每个块只算一路。按符号编号依次收集中奖块，共享百搭只消除一次，金框当把即显示百搭。 */
export function evaluate(state: Spin, unit: number) {
  const { orl, ebb, esb } = state;
  const ids: number[] = [];
  for (const key in ebb) ids[ebb[key].fp] = +key;
  const columns: number[][] = [];
  state.now = 1;
  for (let start = 0; start < 36; start += 6) {
    const reel: number[] = [];
    for (let i = start; i < start + 6; i++) {
      if (orl[i] === config.scatter) state.sc++;
      if (orl[i] !== config.locked) reel.push(i);
      if (ids[i]) i = ebb[ids[i]].lp;
    }
    columns.push(reel);
    state.nowpr.push(reel.length);
    state.now *= reel.length;
  }
  const rates: Record<number, number> = {};
  const hit = new Set<number>();
  let total = 0;
  for (let symbol = 2; symbol < config.payouts.length; symbol++) {
    const first = columns[0].filter((p) => orl[p] === symbol);
    if (!first.length) continue;
    let ways = first.length, length = 1;
    for (; length < columns.length; length++) {
      const before = first.length;
      for (const p of columns[length]) if (orl[p] === symbol || orl[p] === config.wild) first.push(p);
      if (first.length === before) break;
      ways *= first.length - before;
    }
    if (length < 3) continue;
    const rate = config.payouts[symbol][length - 3];
    const win = rate * ways * unit;
    total += win;
    rates[symbol] = rate;
    state.snww[symbol] = ways;
    state.lw[symbol] = win / 100;
    const blocks = first.map((p) => esb[ids[p]] ?? { Value: [p] });
    state.bwp[symbol] = { Value: blocks };
    state.wp[symbol] = { Value: blocks.flatMap((b) => b.Value) };
    for (const p of first) hit.add(p);
  }
  for (const p of hit) {
    if (p === config.ape[0] || p === config.ape[1]) continue;
    const id = ids[p];
    if (!id) state.ptbr.push(p);
    else if (ebb[id].bt === config.gold) {
      state.eb[id] = { ...ebb[id], bt: config.normal };
      state.rl.fill(config.wild, p, ebb[id].lp + 1);
    } else {
      state.ptbr.push(...esb[id].Value);
      delete state.es[id];
      delete state.eb[id];
    }
  }
  state.rwsp = total ? JSON.stringify(rates).replace(/:(\d+)/g, ":$1.0") : "null";
  state.twbm = total / 100;
  return total;
}

/** 校验串中的展示金额至少保留一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 按行写入转换后的盘面，中奖坐标为列行对。MT 固定为 1，MG 已包含整盘倍数。 */
export function hashResult(state: Spin, turn: number, bet: number, payout: number) {
  let text = `${turn}:`;
  for (let row = 0; row < 6; row++) {
    for (let p = row; p < 36; p += 6) text += state.rl[p] + (p < 30 ? ";" : "#");
  }
  const suffix = `MV#${decimal(bet)}#MT#1#`;
  if (!state.twbm) text += suffix;
  for (const symbol in state.wp) {
    text += `R#${symbol}#`;
    for (const p of state.wp[symbol].Value) text += `${Math.floor(p / 6)}${p % 6}`;
    text += `#${suffix}`;
  }
  return `${text}MG#${payout ? decimal(payout) : "0"}#`;
}

/** 历史使用普通数组，空的位置表显示为 null。 */
function lists(map: Spin["es"]) {
  const result: Record<number, number[]> = {};
  for (const key in map) result[key] = map[key].Value;
  return Object.keys(result).length ? result : null;
}

/** 去掉 protobuf 子消息原型，保证二进制恢复前后的历史都是普通 JSON 对象。 */
function blocks(map: Spin["eb"]) {
  const result: Spin["eb"] = {};
  for (const key in map) result[key] = { ...map[key] };
  return result;
}

/** 只转换已结算结果的协议包装和空值，不再计算或推进游戏。 */
export function historyDetail(state: Spin) {
  const { rs, fs } = state;
  const bwp: Record<number, number[][]> = {};
  for (const key in state.bwp) bwp[key] = state.bwp[key].Value.map((b) => b.Value);
  return {
    ...state,
    wp: lists(state.wp), bwp: state.twbm ? bwp : null,
    lw: state.twbm ? state.lw : null, snww: state.twbm ? state.snww : null,
    rwsp: JSON.parse(state.rwsp) as Record<number, number> | null,
    esb: lists(state.esb), es: lists(state.es), ebb: blocks(state.ebb), eb: blocks(state.eb),
    ptbr: state.ptbr.length ? state.ptbr : null,
    fstc: state.st === config.base ? null : state.fstc,
    fs: fs ? { ...fs } : null,
    rs: rs ? {
      esst: rs.esst, bweb: blocks(rs.bweb),
      espt: Object.fromEntries(Object.entries(rs.espt).map(([k, v]) => [k, { ...v }])),
      rns: rs.rns.map((r) => r.Value), es: lists(rs.es), eb: Object.keys(rs.eb).length ? blocks(rs.eb) : null,
    } : null,
    crtw: 0, ab: null, pmt: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
  };
}
