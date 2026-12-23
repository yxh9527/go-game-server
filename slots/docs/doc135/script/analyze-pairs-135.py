#!/usr/bin/env python3
"""对 doc135/script/pairs-135.json 做结构分析。

判据（三条都来自实测，别改）：
1. 多重集合：wire 的前 len(pt) 字节里，除 1 个"多出"外，其余取值分布与 pt 完全一致
   → 不是 XOR / 流密码 / 分组加密，是按字节重排。
2. 那个"多出"的字节恒在 wire[9]；被它挤掉的 pt 字节恒在 wire 末尾。
3. 位置差异数：两两比对时 pt 只差 ~10 位，wire 差 75+ 位
   → 重排顺序不是固定表，随请求/数据变化。

用法：python3 doc135/script/analyze-pairs-135.py
"""
import json
import os
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
data = json.load(open(os.path.join(HERE, "pairs-135.json")))
pairs = data["pairs"]

print("== 1. 多重集合（pt → wire 前 len(pt) 字节）==")
for i, p in enumerate(pairs):
    pt = bytes.fromhex(p["pt_hex"])
    wr = bytes.fromhex(p["wire_hex"])
    seg = wr[: len(pt)]
    cw, cp = Counter(seg), Counter(pt)
    extra = {k: cw[k] - cp.get(k, 0) for k in cw if cw[k] > cp.get(k, 0)}
    missing = {k: cp[k] - cw.get(k, 0) for k in cp if cp[k] > cw.get(k, 0)}
    print(
        f"  #{i} {p['endpoint'].split('/')[-2]}/{p['endpoint'].split('/')[-1]} "
        f"pt={len(pt)} wire={len(wr)} "
        f"extra={{{', '.join(hex(k) for k in extra)}}} "
        f"missing={{{', '.join(hex(k) for k in missing)}}} "
        f"wire[9]={wr[9]:#04x} wire[-1]={wr[-1]:#04x}"
    )

print("\n== 2. 差异字节的位置 ==")
for i, p in enumerate(pairs):
    pt = bytes.fromhex(p["pt_hex"])
    wr = bytes.fromhex(p["wire_hex"])
    seg = wr[: len(pt)]
    cw, cp = Counter(seg), Counter(pt)
    extra = [k for k in cw if cw[k] > cp.get(k, 0)]
    missing = [k for k in cp if cp[k] > cw.get(k, 0)]
    print(
        f"  #{i} extra_pos={[j for j, b in enumerate(seg) if extra and b == extra[0]]} "
        f"tail={wr[-1]:#04x} missing_val={[hex(v) for v in missing]} "
        f"missing_pos_in_pt={[j for j, b in enumerate(pt) if missing and b == missing[0]]}"
    )

print("\n== 3. 位置差异数（判固定置换）==")
spin = [p for p in pairs if "Spin" in p["endpoint"]]
P = [bytes.fromhex(p["pt_hex"]) for p in spin]
W = [bytes.fromhex(p["wire_hex"]) for p in spin]
for a in range(len(spin)):
    for b in range(a + 1, len(spin)):
        dp = [i for i in range(len(P[a])) if P[a][i] != P[b][i]]
        dw = [j for j in range(len(W[a]) - 1) if j != 9 and W[a][j] != W[b][j]]
        verdict = "固定置换" if len(dp) == len(dw) else "非固定置换（顺序随请求变）"
        print(f"  Spin {a}-{b}: pt_diff={len(dp)} wire_diff={len(dw)} → {verdict}")
