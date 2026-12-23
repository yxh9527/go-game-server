# 少林足球（Shaolin Soccer）— 手动选择特殊玩法（Select）

- 游戏 ID：67
- 中文名：少林足球
- 英文名：Shaolin Soccer

## 选择时机

主游戏旋转后，响应 `nst = 31`（`SPIN_TYPE.FREE_SPIN_SELECTION`）时进入免费旋转的球员选择界面，由玩家从 5 个球员符号中选择一个。

| 发送值（`ps`） | 符号 | 说明 | 免费旋转次数 |
| --- | --- | --- | --- |
| `2` | `PLAYER_1` | 金色前锋 | 4 次 |
| `3` | `PLAYER_2` | 红色门将 | 6 次 |
| `4` | `PLAYER_3` | 紫色后卫 | 8 次 |
| `5` | `PLAYER_4` | 蓝色边锋 | 10 次 |
| `6` | `PLAYER_5` | 绿色前卫 | 12 次 |

- 所选球员符号会成为免费旋转期间转轴上唯一的球员符号。
- 免费旋转次数越少，波动性越高。
- 30 秒内未选择时，前端会随机挑选一个球员符号并自动开始。
- 玩家已选球员但 30 秒内未点“开始”时，游戏自动开始。

## 发送选择请求

- 请求路径：`v4/Spin/Free/PlayerSelection`
- 请求字段：`ps`（字段号 `41`，int32）
- 可发送值：`2 / 3 / 4 / 5 / 6`（即 `SYMBOL.PLAYER_1 .. SYMBOL.PLAYER_5`）

## 前端代码依据

- `SLSAPIClient.fsPlayerSelection`：构造 `{ ps, ias }` 并请求 `v4/Spin/Free/PlayerSelection`，请求 schema 中显式声明 `ps` 为字段 41
- `FreeSpinSelectionController`：5 个选项按 `SYMBOL.PLAYER_1 + i` 初始化，对应免费旋转次数 `[4, 6, 8, 10, 12]`
- `FreeSpinSelectionItem`：点击按钮回传所选符号值 `PLAYER_1..PLAYER_5`（`2..6`）
