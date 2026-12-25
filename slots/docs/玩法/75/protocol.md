# 75 福运象财神（Ganesha Fortune） 协议

数据来源：`slots/proto/75.proto`（由 `static/client/slots/75` 静态资源导出）。
传输：`application/octet-stream`，v4 protobuf；传输层字节变换见 `slots/src/core/pgEncryption.ts`。

## `v4/Spin`

### 请求 `pg.slot.GaneshaFortuneBetRequest`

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
| 103 | `twp` | `map<int32, Int32List>` | 业务 |
| 104 | `trl` | `repeated int32` | 业务 |
| 105 | `torl` | `repeated int32` | 业务 |
| 106 | `orl` | `repeated int32` | 业务 |
| 107 | `bwp` | `map<int32, Int32ListCollection>` | 业务 |
| 108 | `now` | `int32` | 业务 |
| 109 | `nowpr` | `repeated int32` | 业务 |
| 110 | `snww` | `map<int32, int32>` | 业务 |
| 111 | `esb` | `map<int32, Int32List>` | 业务 |
| 112 | `ebb` | `map<int32, UltraWinBlock>` | 业务 |
| 113 | `es` | `map<int32, Int32List>` | 业务 |
| 114 | `eb` | `map<int32, UltraWinBlock>` | 业务 |
| 115 | `ssaw` | `double` | 业务 |
| 116 | `tptbr` | `repeated int32` | 业务 |
| 117 | `ptbr` | `repeated int32` | 业务 |
| 118 | `ptbrp` | `repeated int32` | 业务 |
| 119 | `wml` | `int32` | 业务 |
| 120 | `esm` | `map<int32, int32>` | 业务 |
| 121 | `sc` | `int32` | 业务 · confirmed on Spin wire |
| 122 | `rs` | `GaneshaFortuneRespin` | 业务 |
| 123 | `fs` | `GaneshaFortuneFreeSpin` | 业务 |
| 900 | `ci` | `SlotGameInfoResponse` | 仅 GameInfo/Get · v4/GameInfo/Get only |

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

### `ci` 载荷 `pg.slot.SlotGameInfoResponse`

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

### 子消息 `pg.slot.Common`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `bl` | `double` | 业务 |
| 2 | `inwe` | `bool` | 业务 |
| 3 | `iuwe` | `bool` | 业务 |
| 4 | `cc` | `string` | 业务 |
| 11 | `cs` | `repeated double` | 业务 |
| 12 | `ml` | `repeated int32` | 业务 |
| 13 | `mxl` | `int32` | 业务 |
| 21 | `fb` | `FeatureBuy` | 业务 |
| 22 | `wt` | `WinThreshold` | 业务 |
| 23 | `maxwm` | `Int32Nullable` | 业务 |
| 24 | `gcs` | `map<string, GameConfigurationSetting>` | 业务 |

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

### 子消息 `pg.slot.GaneshaFortuneFreeSpin`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `s` | `int32` | 业务 |
| 2 | `ts` | `int32` | 业务 |
| 3 | `as` | `int32` | 业务 |
| 4 | `lwa` | `double` | 业务 |
| 5 | `aw` | `double` | 业务 |

### 子消息 `pg.slot.GaneshaFortuneRespin`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `esst` | `map<int32, SymbolTransformation>` | 业务 |
| 2 | `espt` | `map<int32, PositionTransformation>` | 业务 · confirmed on Spin wire |
| 3 | `rns` | `repeated Int32List` | 业务 |
| 4 | `trns` | `repeated int32` | 业务 |
| 5 | `bweb` | `map<int32, UltraWinBlock>` | 业务 |

### 子消息 `pg.slot.SymbolTransformation`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `os` | `int32` | 业务 |
| 2 | `ns` | `int32` | 业务 |

### 子消息 `pg.slot.UltraWinBlock`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `fp` | `int32` | 业务 |
| 2 | `lp` | `int32` | 业务 |
| 3 | `bt` | `int32` | 业务 |
| 4 | `ls` | `int32` | 业务 |

### 子消息 `pg.slot.WinThreshold`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `mw` | `double` | 业务 |
| 2 | `bw` | `double` | 业务 |
| 3 | `mgw` | `double` | 业务 |
| 4 | `smgw` | `double` | 业务 |

### 子消息 `pg.slot.PositionTransformation`

| 字段号 | 名称 | 类型 | 说明 |
| --- | --- | --- | --- |
| 1 | `op` | `repeated int32` | 业务 |
| 2 | `np` | `repeated int32` | 业务 |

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

- testData 文件：13，gd 字段：57
- 除下列历史附加字段外，gd 字段均见于事务响应。
- BetHistory 附加字段（此游戏的 Spin schema 未声明）：ab
- BetHistory JSON 只用于核对字段与值形状，不证明 wire 字段号或字节布局。
