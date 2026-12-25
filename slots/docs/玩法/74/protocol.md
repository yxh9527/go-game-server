 # 74 麻将胡了2（Mahjong Ways 2） 协议

## 初盘面

未玩过或没有历史数据时，`v4/GameInfo/Get` 返回 `testData/init_74.json` 抓取的初盘面，数据固化在 `config.ts` 的 `initial`，包含 `rl`、`orl`、`ssb`、`ss`。该盘面仅用于入场展示，不计入开奖或历史结算。

数据来源：`slots/proto/74.proto`（由 `static/client/slots/74` 静态资源导出）。
传输：`application/octet-stream`，v4 protobuf；传输层字节变换见 `slots/src/core/pgEncryption.ts`。

## `v4/Spin`

### 请求 `pg.slot.MahjongWays2BetRequest`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `atk` | `string` | 信封 |
| 2 | `btt` | `int32` | 信封 |
| 3 | `pf` | `uint32` | 信封 |
| 5 | `id` | `string` | 业务 |
| 12 | `wk` | `string` | 信封 |
| 21 | `cs` | `double` | 业务 |
| 22 | `ml` | `int32` | 业务 |
| 24 | `fb` | `int32` | 业务 |
| 31 | `ab` | `int32` | 业务 |

### 响应 `pg.slot.SlotCommonResponse`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `sid` | `string` | 信封 |
| 2 | `psid` | `string` | 信封 |
| 3 | `st` | `int32` | 信封 |
| 4 | `nst` | `int32` | 信封 |
| 5 | `pf` | `int32` | 信封 |
| 6 | `aw` | `double` | 信封 |
| 7 | `wid` | `uint32` | 信封 |
| 8 | `wt` | `string` | 信封 |
| 9 | `wk` | `string` | 信封 |
| 10 | `wbn` | `Bonus` | 信封 |
| 11 | `wfg` | `FreeGame` | 信封 |
| 12 | `blb` | `double` | 信封 |
| 13 | `blab` | `double` | 信封 |
| 14 | `bl` | `double` | 信封 |
| 15 | `tb` | `double` | 信封 |
| 16 | `tbb` | `double` | 信封 |
| 17 | `tw` | `double` | 信封 |
| 18 | `np` | `double` | 信封 |
| 19 | `ocr` | `string` | 信封 |
| 20 | `mr` | `CommonMarkRead` | 信封 |
| 21 | `ge` | `repeated int32` | 信封 |
| 51 | `ml` | `int32` | 业务 |
| 52 | `cs` | `double` | 业务 |
| 53 | `rl` | `repeated int32` | 业务 |
| 54 | `ctw` | `double` | 业务 |
| 55 | `cwc` | `int32` | 业务 |
| 56 | `fstc` | `map<int32, int32>` | 业务 |
| 57 | `pcwc` | `int32` | 业务 |
| 58 | `rwsp` | `string` | 业务 |
| 59 | `hashr` | `string` | 业务 |
| 60 | `fb` | `Int32Nullable` | 业务 |
| 71 | `gwt` | `int32` | 业务 |
| 72 | `pmt` | `bytes` | 信封 |
| 101 | `wp` | `map<int32, Int32List>` | 业务 |
| 102 | `lw` | `map<int32, double>` | 业务 |
| 103 | `orl` | `repeated int32` | 业务 |
| 104 | `snww` | `map<int32, int32>` | 业务 |
| 105 | `ssb` | `map<int32, int32>` | 业务 |
| 106 | `ss` | `map<int32, int32>` | 业务 |
| 107 | `fs` | `MahjongWays2FreeSpin` | 业务 |
| 108 | `rs` | `MahjongWays2Respin` | 业务 |
| 109 | `ssaw` | `double` | 业务 |
| 110 | `ptbr` | `repeated int32` | 业务 |
| 111 | `sc` | `int32` | 业务 |
| 112 | `mi` | `int32` | 业务 |
| 113 | `wm` | `int32` | 业务 |
| 114 | `lwa` | `double` | 业务 · confirmed on Spin wire |
| 900 | `ci` | `Common` | 仅 GameInfo/Get · v4/GameInfo/Get only |

## `v4/GameInfo/Get`

返回相同的事务响应结构，额外携带 `ci=900`。

### 请求 `pg.slot.SlotGameInfoRequest`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `atk` | `string` | 信封 |
| 2 | `btt` | `int32` | 信封 |
| 3 | `pf` | `uint32` | 信封 |
| 4 | `eatk` | `string` | 信封 |
| 11 | `wid` | `uint32` | 信封 |
| 12 | `wk` | `string` | 信封 |
| 13 | `ocr` | `string` | 信封 |
| 21 | `cs` | `double` | 信封 |
| 22 | `ml` | `int32` | 信封 |

### `ci` 载荷 `pg.slot.Common`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `bl` | `double` | 信封 |
| 2 | `inwe` | `bool` | 信封 |
| 3 | `iuwe` | `bool` | 信封 |
| 4 | `cc` | `string` | 信封 |
| 11 | `cs` | `repeated double` | 业务 |
| 12 | `ml` | `repeated int32` | 业务 |
| 13 | `mxl` | `int32` | 业务 |
| 21 | `fb` | `FeatureBuy` | 信封 |
| 22 | `wt` | `WinThreshold` | 业务 |
| 23 | `maxwm` | `Int32Nullable` | 业务 |
| 24 | `gcs` | `map<string, GameConfigurationSetting>` | 信封 |

## 其它消息

### 子消息 `pg.slot.MahjongWays2FreeSpin`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `aw` | `double` | 业务 |
| 2 | `s` | `int32` | 业务 |
| 3 | `ts` | `int32` | 业务 |
| 4 | `nosa` | `int32` | 业务 |

### 子消息 `pg.slot.MahjongWays2Respin`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `sspt` | `map<int32, ScalarPositionTransformation>` | 业务 · confirmed on Spin wire |
| 2 | `rns` | `repeated Int32List` | 业务 |
| 3 | `rnss` | `repeated Int32List` | 业务 |
| 4 | `bsb` | `repeated int32` | 业务 |

### 子消息 `pg.slot.Data`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 51 | `ml` | `int32` | 业务 |
| 52 | `cs` | `double` | 业务 |
| 53 | `rl` | `repeated int32` | 业务 |
| 54 | `ctw` | `double` | 业务 |
| 55 | `cwc` | `int32` | 业务 |
| 56 | `fstc` | `map<int32, int32>` | 业务 |
| 57 | `pcwc` | `int32` | 业务 |
| 58 | `rwsp` | `string` | 业务 |
| 59 | `hashr` | `string` | 业务 |
| 60 | `fb` | `Int32Nullable` | 业务 |
| 71 | `gwt` | `int32` | 业务 |
| 101 | `wp` | `map<int32, Int32ListCollection>` | 业务 |
| 102 | `lw` | `map<int32, double>` | 业务 |

### 子消息 `pg.slot.WinThreshold`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `mw` | `double` | 业务 |
| 2 | `bw` | `double` | 业务 |
| 3 | `mgw` | `double` | 业务 |
| 4 | `smgw` | `double` | 业务 |

### 子消息 `pg.slot.ScalarPositionTransformation`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `op` | `int32` | 业务 |
| 2 | `np` | `int32` | 业务 |

### 子消息 `pg.slot.Bonus`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `k` | `string` | 业务 |
| 2 | `ks` | `repeated string` | 业务 |
| 3 | `n` | `string` | 业务 |
| 4 | `bid` | `uint32` | 业务 |
| 5 | `baid` | `uint32` | 业务 |
| 6 | `bt` | `int32` | 业务 |
| 7 | `gids` | `repeated uint32` | 业务 |
| 8 | `gidl` | `UInt32Nullable` | 业务 |
| 9 | `ba` | `double` | 业务 |
| 10 | `ibra` | `double` | 业务 |
| 11 | `minca` | `DoubleNullable` | 业务 |
| 12 | `mca` | `DoubleNullable` | 业务 |
| 13 | `bra` | `double` | 业务 |
| 14 | `s` | `int32` | 业务 |
| 15 | `ck` | `string` | 业务 |
| 16 | `bca` | `DoubleNullable` | 业务 |
| 17 | `ca` | `DoubleNullable` | 业务 |
| 18 | `cgid` | `UInt32Nullable` | 业务 |
| 19 | `cd` | `int64` | 业务 |
| 20 | `ed` | `Int64Nullable` | 业务 |
| 21 | `isd` | `bool` | 业务 |

### 子消息 `pg.slot.CommonMarkRead`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `ts` | `int32` | 业务 |

### 子消息 `pg.slot.DoubleNullable`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `__value` | `double` | 业务 |

### 子消息 `pg.slot.FeatureBuy`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `is` | `bool` | 业务 |
| 2 | `bm` | `int32` | 业务 |
| 3 | `t` | `double` | 业务 |
| 4 | `bms` | `repeated double` | 业务 |

### 子消息 `pg.slot.FreeGame`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `k` | `string` | 业务 |
| 2 | `n` | `string` | 业务 |
| 3 | `fgid` | `uint32` | 业务 |
| 4 | `baid` | `uint32` | 业务 |
| 5 | `gids` | `repeated uint32` | 业务 |
| 6 | `gidl` | `UInt32Nullable` | 业务 |
| 7 | `gc` | `int32` | 业务 |
| 8 | `tg` | `int32` | 业务 |
| 9 | `ba` | `double` | 业务 |
| 10 | `minca` | `DoubleNullable` | 业务 |
| 11 | `mca` | `DoubleNullable` | 业务 |
| 12 | `m` | `int32` | 业务 |
| 13 | `cs` | `double` | 业务 |
| 14 | `ck` | `string` | 业务 |
| 15 | `bca` | `DoubleNullable` | 业务 |
| 16 | `ca` | `DoubleNullable` | 业务 |
| 17 | `cgid` | `UInt32Nullable` | 业务 |
| 18 | `ed` | `Int64Nullable` | 业务 |
| 19 | `s` | `int32` | 业务 |
| 20 | `ct` | `string` | 业务 |
| 21 | `isd` | `bool` | 业务 |

### 子消息 `pg.slot.GameConfigurationSetting`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `is` | `bool` | 业务 |
| 2 | `bm` | `int32` | 业务 |
| 3 | `t` | `double` | 业务 |
| 4 | `bms` | `repeated double` | 业务 |

### 子消息 `pg.slot.Int32List`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `__value` | `repeated int32` | 业务 |

### 子消息 `pg.slot.Int32ListCollection`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `__value` | `repeated Int32List` | 业务 |

### 子消息 `pg.slot.Int32Nullable`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `__value` | `int32` | 业务 |

### 子消息 `pg.slot.Int64Nullable`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `__value` | `int64` | 业务 |

### 子消息 `pg.slot.UInt32Nullable`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `__value` | `uint32` | 业务 |

## testData 核对

- testData 文件：14，gd 字段：48
- 除下列历史附加字段外，gd 字段均见于事务响应。
- BetHistory 附加字段（此游戏的 Spin schema 未声明）：ab
- BetHistory JSON 只用于核对字段与值形状，不证明 wire 字段号或字节布局。
