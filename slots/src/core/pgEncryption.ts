/**
 * PG slot 传输层字节变换（135 / wild-bounty-sd）。
 *
 * 线上 wire 不是加密，是「按种子做一次 Fisher-Yates 置换 + 在 pos 处插入 1 字节 marker」：
 *
 *   seed = marker + posRaw
 *   pos  = posRaw % plain.length
 *   wire = insert(shuffle(plain, seed), pos, marker)
 *
 * posRaw = 游戏信息 index 的各位数字之和（`h0(index)`）。marker 是发送方每次随机取的 0..255，
 * 就写在 wire[pos] 上，所以收方只要知道 posRaw 就能解回去：取出该字节当 marker，再逆置换。
 *
 * 置换算法是页面 q5i[72]（类名 L9K）里的 BigInt 版 xoroshiro：状态不做 32 位掩码，
 * 数值会随迭代无限增长。复刻时不要「优化」成 uint32，否则第一轮之后就对不上。
 */

/** 页面 L9K 的等价实现：BigInt 状态，无掩码。 */
export class PgWireRandom {
  private s0: bigint;
  private s1: bigint;

  constructor(seed: number | bigint) {
    const start = BigInt(seed);
    this.s0 = start;
    this.s1 = start + 1n;
  }

  next(): bigint {
    let s0 = this.s0;
    const s1 = this.s1;
    this.s0 = s1;
    s0 ^= s0 << 23n;
    s0 ^= s0 >> 17n;
    s0 ^= s1;
    s0 ^= s1 >> 26n;
    this.s1 = s0;
    return s1 + s0;
  }

  nextInt(bound: number): number {
    if (!Number.isInteger(bound) || bound < 1) {
      throw new RangeError(`nextInt 需要正整数上界，收到 ${bound}`);
    }
    return Number(this.next() % BigInt(bound));
  }

  /** 就地 Fisher-Yates，对应页面 L9K.prototype.shuffle。 */
  shuffle(buf: Uint8Array): Uint8Array {
    for (let i = buf.length - 1; i > 0; i -= 1) {
      const j = this.nextInt(i + 1);
      const swap = buf[i]!;
      buf[i] = buf[j]!;
      buf[j] = swap;
    }
    return buf;
  }

  /** 就地逆置换：先记下同一串 j，再倒序交换回去。 */
  unshuffle(buf: Uint8Array): Uint8Array {
    const swaps = new Uint32Array(buf.length);
    for (let i = buf.length - 1; i > 0; i -= 1) {
      swaps[i] = this.nextInt(i + 1);
    }
    for (let i = 1; i < buf.length; i += 1) {
      const j = swaps[i]!;
      const swap = buf[i]!;
      buf[i] = buf[j]!;
      buf[j] = swap;
    }
    return buf;
  }
}

/** 页面 P4 开头的 `h0(gameInfo.index)`：各位数字之和。 */
export function wirePosRaw(gameInfoIndex: number): number {
  if (!Number.isSafeInteger(gameInfoIndex) || gameInfoIndex < 0) {
    throw new RangeError(`游戏信息 index 需要非负整数，收到 ${gameInfoIndex}`);
  }
  let rest = gameInfoIndex;
  let sum = 0;
  while (rest !== 0) {
    sum += rest % 10;
    rest = Math.trunc(rest / 10);
  }
  return sum;
}

function assertByte(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xff) {
    throw new RangeError(`${name} 需要 0..255 的整数，收到 ${value}`);
  }
}

function assertPosRaw(posRaw: number): void {
  if (!Number.isSafeInteger(posRaw) || posRaw < 0) {
    throw new RangeError(`posRaw 需要非负整数，收到 ${posRaw}`);
  }
}

/** 明文 -> wire。marker 由发送方每次随机取 1 字节（0..255）。 */
export function encodeSlotWire(plain: Uint8Array, marker: number, posRaw: number): Uint8Array {
  assertByte(marker, "marker");
  assertPosRaw(posRaw);
  if (plain.length === 0) throw new RangeError("明文不能为空");

  const body = plain.slice();
  new PgWireRandom(marker + posRaw).shuffle(body);
  const pos = posRaw % body.length;
  const wire = new Uint8Array(body.length + 1);
  wire.set(body.subarray(0, pos), 0);
  wire[pos] = marker;
  wire.set(body.subarray(pos), pos + 1);
  return wire;
}

/** wire -> 明文，同时返回从 wire[pos] 取出的 marker。 */
export function decodeSlotWire(
  wire: Uint8Array,
  posRaw: number,
): { plain: Uint8Array; marker: number } {
  assertPosRaw(posRaw);
  if (wire.length < 2) throw new RangeError(`wire 至少 2 字节，收到 ${wire.length}`);

  const plainLength = wire.length - 1;
  const pos = posRaw % plainLength;
  const marker = wire[pos]!;
  const body = new Uint8Array(plainLength);
  body.set(wire.subarray(0, pos), 0);
  body.set(wire.subarray(pos + 1), pos);
  new PgWireRandom(marker + posRaw).unshuffle(body);
  return { plain: body, marker };
}
