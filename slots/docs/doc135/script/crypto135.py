"""135 (wild-bounty-sd) 协议层字节变换的参考实现。

从页面里抽出来的三件事:
  L9K        = q5i[72],BigInt 版 xoroshiro 风格 PRNG(无掩码,状态会无限增长)
  shuffle    = L9K.prototype.shuffle,Fisher-Yates,nextInt(i+1)
  P4         = 先 new L9K(marker + pos).shuffle(src) 就地置换,再在 pos 处插入 marker

所以:
  wire     = insert(shuffle(protobuf, seed = marker + pos), pos, marker)
  protobuf = unshuffle(remove(wire, pos), seed = marker + pos)

pos 来自游戏信息字段(实测 h0(...) = 9),marker 是发送方每次随机取的 1 字节,写在 wire[pos]。

自检: python3 doc135/script/crypto135.py
"""


class L9K:
    """页面 q5i[72]。状态是 BigInt,移位不做 32 位掩码 —— 复刻时不要"优化"成 uint32。"""

    __slots__ = ("s",)

    def __init__(self, seed: int):
        self.s = [seed, seed + 1]

    def next(self) -> int:
        s0, s1 = self.s
        self.s[0] = s1
        s0 ^= s0 << 23
        s0 ^= s0 >> 17
        s0 ^= s1
        s0 ^= s1 >> 26
        self.s[1] = s0
        return s1 + s0

    def next_int(self, n: int) -> int:
        return self.next() % n

    def shuffle(self, buf, seed=None):
        if seed is not None:
            self.s = [seed, seed + 1]
        for i in range(len(buf) - 1, 0, -1):
            j = self.next_int(i + 1)
            buf[i], buf[j] = buf[j], buf[i]
        return buf

    def unshuffle(self, buf, seed=None):
        """L9K.prototype.deshuffle 的等价形式:记录同一串 j,再倒序交换。"""
        if seed is not None:
            self.s = [seed, seed + 1]
        js = [0] * len(buf)
        for i in range(len(buf) - 1, 0, -1):
            js[i] = self.next_int(i + 1)
        for i in range(1, len(buf)):
            j = js[i]
            buf[i], buf[j] = buf[j], buf[i]
        return buf


def encode(protobuf: bytes, marker: int, pos_raw: int) -> bytes:
    src = bytearray(protobuf)
    pos = pos_raw % len(src)
    L9K(marker + pos_raw).shuffle(src)
    return bytes(src[:pos] + bytes([marker]) + src[pos:])


def decode(wire: bytes, pos_raw: int) -> tuple[bytes, int]:
    pos = pos_raw % (len(wire) - 1)
    marker = wire[pos]
    body = bytearray(wire[:pos] + wire[pos + 1:])
    L9K(marker + pos_raw).unshuffle(body)
    return bytes(body), marker


def _self_test():
    import json
    import os

    here = os.path.dirname(os.path.abspath(__file__))

    # 1) PRNG 逐值比对(页面实测)
    r = L9K(100)
    got = [r.next() for _ in range(8)]
    want = [838867302, 847255849, 7036875265425553, 14144118431976054,
            59030045613755638108980, 59620339735298830504240,
            495176016304911017059612774967, 995303791881522302535487621790]
    assert got == want, "L9K.next 与页面不一致"

    # 2) 真实 wire 向量:encode(protobuf, marker, 9) == wire,且 decode 回到 protobuf
    vectors = json.load(open(os.path.join(here, "p4-vectors-135.json")))["vectors"]
    for v in vectors:
        pb = bytes.fromhex(v["protobuf_hex"])
        wire = bytes.fromhex(v["wire_hex"])
        assert encode(pb, v["marker"], 9) == wire, f"encode 不一致 marker={v['marker']}"
        back, m = decode(wire, 9)
        assert back == pb and m == v["marker"], f"decode 不一致 marker={v['marker']}"

    # 3) 页面 P4 矩阵:6 长度 x 5 marker,恒等输入下逐字节对齐
    matrix = json.load(open(os.path.join(here, "p4-matrix-135.json")))
    for key, want_hex in matrix.items():
        if "/" not in key:
            continue
        n, marker = key.split("/")
        out = encode(bytes(i & 0xFF for i in range(int(n))), int(marker), 9)
        assert out.hex() == want_hex, f"P4 矩阵不一致 {key}"

    print(f"ok: PRNG 8 值、{len(vectors)} 组真实向量、"
          f"{sum(1 for k in matrix if '/' in k)} 组页面矩阵")


if __name__ == "__main__":
    _self_test()
