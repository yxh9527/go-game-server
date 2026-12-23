# 赏金女王（Queen of Bounty）— 手动选择特殊玩法（Select）

- 游戏 ID：84
- 中文名：赏金女王
- 英文名：Queen of Bounty

## 选择时机

主游戏旋转触发免费旋转模式（3 个或更多夺宝符号）后，响应 `nst = 3`（`FREESPIN_SELECTION`）时进入手动选择界面，由玩家三选一。

响应中额外的夺宝符号会叠加到各项免费旋转次数上：

| 选项 | 免费旋转次数 | 奖金倍数序列 | 额外夺宝符号附加 |
| --- | --- | --- | --- |
| `0` | 20 次 | x1 / x2 / x3 / x5 | 每个 +4 次 |
| `1` | 10 次 | x3 / x6 / x9 / x20 | 每个 +2 次 |
| `2` | 5 次 | x6 / x12 / x18 / x40 | 每个 +1 次 |

## 发送选择请求

- 请求路径：`v4/Spin/Bonus`
- 请求字段：`pft`（字段号 `41`，int32）
- 可发送值：`0 / 1 / 2`，分别对应上表的 20 次 / 10 次 / 5 次选项

## 前端代码依据

- `CB2ApiClient.freeSpinSelection`：构造 `{ pft }` 并请求 `v4/Spin/Bonus`，请求 schema 中 `pft` 为字段 41
- `FreeSpinTransitionController`：三个选项按钮 `selectionA/B/C` 分别对应 20 / 10 / 5 次免费旋转，点击后回传选项索引 `0 / 1 / 2`
