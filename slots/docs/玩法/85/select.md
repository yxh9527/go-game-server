# 阿拉丁神灯（Genie's 3 Wishes）— 手动选择特殊玩法（Select）

- 游戏 ID：85
- 中文名：阿拉丁神灯
- 英文名：Genie's 3 Wishes

## 选择时机

主游戏旋转触发免费旋转模式（3、4 或 5 个夺宝符号）后，响应 `nst = 3`（`SPIN_TYPE.FREE_SPIN_SELECTION`）时进入免费旋转模式选择界面，由玩家三选一。

| 发送值（`uft`） | 模式常量 | 免费旋转次数 | 模式说明 |
| --- | --- | --- | --- |
| `0` | `A_ALL_HIGH_PAYOUT` | 12 次 | 只出现高赔付符号；扑克符号从转轴移除 |
| `1` | `B_TRAVEL_WILD` | 8 次 | 百搭符号保留，并在下一次旋转中向左移动一个卷轴，直到第 1 轴 |
| `2` | `C_X5_MULTIPLIER` | 5 次 | 奖金倍数从 x5 开始，每次免费旋转增加 5，最高 x100 |

- 每个 `+1 免费旋转` 符号额外奖励 1 次免费旋转。
- 30 秒内未选择时，系统随机挑选一个模式继续游戏。

## 发送选择请求

- 请求路径：`v4/Spin`（与普通 Spin 同一路径）
- 请求字段：`uft`（字段号 `41`，int32）
- 可发送值：`0 / 1 / 2`，分别对应上表三种模式

## 前端代码依据

- `GTWAPIClient.selectionSpin`：构造 `{ uft }` 并请求 `v4/Spin`，请求 schema 中 `uft` 为字段 41
- `FreeSpinSelectionController`：选项索引 `0 / 1 / 2` 经 `selectedCallback` 传入 `selectionSpin`
- `GameConstant.FREE_SPIN_FEATURE`：`A_ALL_HIGH_PAYOUT = 0`、`B_TRAVEL_WILD = 1`、`C_X5_MULTIPLIER = 2`
