# 取消超时 REPLACE — A 端实施回交

> 对应 `doc/机器人与水池控制-取消超时REPLACE修改意见.md` **第二步 + 第三步盘点**。  
> A＝`D:/project/gogame`；B 零派奖结算例外已完成（本回交不改 B）。

## 1. 修改文件

| 文件 | 变更 |
|---|---|
| `game-server/src/wallet/round-finance.ts` | `settle`：NORMAL/BANKER_NET 全零 `payout` 跳过 `reserveNow`/REPLACE；有正派彩仍 `allowReplace` 预留。`settleNet`：仅 `totalNet>0`（对齐 B `seatNetNeedsPositivePoolFunding`）且精确预留 hash 不同才 REPLACE |
| `test/game-server/wallet/round-finance.test.ts` | 零派奖无二次 PrePay/REPLACE；正派彩仍 PrePay |
| `test/game-server/core/seat-liability-reserve.test.ts` | totalNet≤0 / 负净额不 REPLACE；totalNet>0 仍 REPLACE |
| `doc/机器人与水池控制-取消超时REPLACE实施回交.md` | 本回交 |

未改：`awaitReserveLottery` / `ensureReservedOrForceLose`（超时仍 forceLose）；proto 字段保留。

## 2. 适用玩法 / 结算模式

| 模式 | 行为 |
|---|---|
| **NORMAL**（百家乐/龙虎/百人/街机等） | 结算 items 全部 `payout` 为 `"0"`/`"0.00"` → 直接 Settlement，不二次 PrePay、不 REPLACE。任一项正派彩 → 原逻辑预留（可 REPLACE） |
| **BANKER_NET**（有真人庄的 31/58/59） | 同上按 `payout` 判断；正 `netScore` 会形成正 `payout`，不会误入零派奖跳过 |
| **SEAT_NET**（牛牛/炸金花/三公/十三水/黑杰克等带入净额） | `totalNet≤0`：hash 不同也不 REPLACE，可带旧 `reservationId` 或不带。`totalNet>0`：精确预留 hash 不同仍 REPLACE |
| 开奖前 PrePay 超时 | `ensureReservedOrForceLose` 仍 forceLose；随后结算若零派奖走上面跳过路径；旁注等仍有正派彩则走有应付款路径 |

## 3. 第三步：REPLACE 残留调用方盘点

全仓库 `replaceReservationId` / `allowReplace`：

| 位置 | 角色 | 本轮后 |
|---|---|---|
| `round-finance.ts` `reserveNow(..., allowReplace)` | 唯一实现：查 B 状态后带 `replaceReservationId` | **保留** |
| `round-finance.ts` `settle` → `reserveNow(..., true)` | NORMAL/BANKER_NET 结算前预留 | **仅正派彩**仍走；零派奖已跳过 |
| `round-finance.ts` `settleNet` → `reserveNow(..., true)` ×2 | 本地/远端精确预留 hash 不同 | **仅 totalNet>0** 仍走 |
| `shared/rpc/proto/lottery.proto` `replaceReservationId = 11` | 协议字段 | **建议暂不删**（混合版本 / 正赔付 REPLACE 仍可能用） |
| `game-server/src/wallet/types.ts` | TS 请求类型 | 随 proto 保留 |
| `test/fixtures/seat-finance-authority.ts` | mock 处理 REPLACE | 测试保留 |

**超时输局路径已不再发 REPLACE：**

- PrePay 超时 → forceLose → 最终零派奖 `settle`（无二次 PrePay / 无 `replaceReservationId`）
- SEAT_NET 结算 `totalNet≤0` 且旧预留摘要不同（含回执丢失）

**正赔付路径仍保留 REPLACE：**

- NORMAL/BANKER_NET 有正 `payout` 的结算前 `reserveNow(allowReplace=true)`
- SEAT_NET `totalNet>0` 且精确预留 outcomeHash 不同

**建议：** 不删 B 的 REPLACE 实现与 proto 字段号；待 A 全量升级且确认无其它补偿用途后再议。

## 4. 命令结果

```text
npm run typecheck
# tsc --noEmit && tsc --noEmit -p test  → exit 0

node --import tsx --test \
  test/game-server/wallet/round-finance.test.ts \
  test/game-server/core/prepay-force-lose.test.ts \
  test/game-server/core/blackjack-control.test.ts \
  test/game-server/core/seat-liability-reserve.test.ts
# 39 pass, 0 fail
```

## 5. 未跑项

- 未跑全量 `npm test`
- 未对真实 Lottery/Redis 做 P0 清单（超时预留已建/未建、到期释放、迟到 PrePay、旁注赢、真人庄正应收、BET_MISMATCH）联调
- B `go test ./unified/ ./dao/ -count=1` 已跑通（含 BANKER_NET 零池路径）；其余 B 全量/联调未扩
- 未做生产/多版本混合部署验证

## 6. 部署与风险

- **部署顺序：** 先 B（已支持零派奖例外）后 A；回滚 A 时旧逻辑会对零派奖再发 PrePay/REPLACE，B 仍应能处理。
- **BANKER_NET：** B 零池路径已补：`bankerNetNeedsPositivePoolFunding`（玩家 payout + 庄家 max(0,net) 换汇合计 ≤0）允许无预留/旧摘要不匹配直接结算，旧 ACTIVE 按原期限 expire 释放（不 REPLACE）；正应收仍要求预留匹配。
- **SEAT_NET 汇率：** A 无兑换表，同币种直接加总；混合币种保守视为需要池（可能多发 REPLACE，不漏校验）。
- **主注输旁注赢：** 正 `payout` 仍走预留，不进入零派奖跳过。
- 未完成资金 P0 与发布验证前，**不标记上线通过**。
