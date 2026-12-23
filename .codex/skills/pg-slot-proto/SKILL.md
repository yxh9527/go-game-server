---
name: pg-slot-proto
description: Export and verify PG Soft slot protobuf definitions from static/client/slots. Discover bundles by content, unpack with webcrack, extract Cocos decorators and runtime framework descriptors, then check BetHistory JSON and captured plaintext wire separately.
---

# PG Slot Protobuf Export

PG 客户端不随包提供 `.proto`。`Protoutils.roots` 为空不是缺文件：游戏装饰器和框架描述符在每次调用时组装 protobufjs 类型。

## 从静态资源导出

在仓库根目录运行（使用项目的 Node.js 和依赖）：

```bash
skill=.codex/skills/pg-slot-proto/scripts
node "$skill/generate_all.mjs" --jobs 4
node "$skill/verify_testdata.mjs"
node doc135/script/verify-proto-135.mjs slots/proto/135.proto
```

- 默认源是 `static/client/slots`，不是 `downloads` 或旧版 `static/client/elec`。输出到 `slots/proto/<gid>.proto` 和 `slots/docs/玩法/<gid>/protocol.md`。当前静态快照 26 款：24 款 v4（包括 135，直接从静态包导出），24/60 是 legacy v2 JSON。84 在当前快照是 v4；升级按 bundle 内容判断，不按 gid 判断。
- `--work <dir>` 复用 webcrack 产物。源文件更新或换快照时用新 work 目录或 `--force`，不要用旧快照的去混淆缓存。
- 手工定位时选 `assets/main/` 中的入口，以清单、`Protoutils`、模块内容确认；不要写死哈希。`find_game_bundle.mjs --dir static/client/slots/<gid>` 也可用于定位。`deobfuscate.sh <bundle> <out-dir>` 使用固定 `webcrack@2.16.0`。
- 单款导出：`node "$skill/generate_proto.mjs" /tmp/<game>-wc -o /tmp/<gid>.proto`。135 使用 `--package pg.wild_bounty_sd` 保留已发布包名；`doc/协议/PG电子/wild-bounty-sd.proto` 是独立的带注释参考，不是批量导出的输入。

## 提取规则

- `createProtoMessages({ctor, givenName, isRoot})` 和数组形式注册原型，`givenName` 是运行时类型名，`registryKey` 用于查找，`messageName` 是标记。一个模块经常包含多个类；按 IIFE、别名、模块导入及 `__extends` 解析。继承按字段名与编号覆盖；同名类型须区分真实类，不能把 SystemModel 当成事务响应。含 `ml=51`、`cs=52` 的具体事务模型才装配 Spin 信封；`*BetRequest`（包括 QA 请求）不走此分支。
- `@api(name, id, type, isArray, isNested, isNullable, keyType)`：`isArray` 表示 repeated；`keyType` 表示 map（线格式为 `{1:key, 2:value}`）；nullable 标量由 `<Type>Nullable { <type> __value=1; }` 包装，不是 `optional`。`protoMessage(...)[0]().add*()` 是另一种请求声明；还要收集同一 builder 在分支中的 `.add*()`。
- `envelope.mjs` 汇总静态 shell 通用字段。`bvframework.TransactionModel` 和 `PlayerModel` 读取同一响应；钱包 `wid=7`（uint32）、`wbn=10`（Bonus）、`wfg=11`（FreeGame）有实际定义，不是根据历史记录推断。应用打开后，`GameInfo/Get` 先解顶层 `ci=900`，再用 `CommonInfo` 与游戏自己的 SystemModel 解同一段载荷。导出报文保留事务字段及 `ci`，内部有 `bl=1`、`inwe=2`、`iuwe=3`、`cc=4`、`fb=21`、`gcs=24`，再加游戏字段（通常 11–13、22、23）。`gcs` 是 `map<string, GameConfigurationSetting>`。`wt=22` 即使先以 bytes 提取，若本游戏有单独解码的 `WinThreshold` 就用该结构。
- `framework.json` 是本地 `static/client/slots/shared` 的字段描述符快照：从 `common.APIEncryptor.lookupType(protoNested([...]))` 的 `parent.nested` 读取辅助类型；`bvframework` 闭包中的 `CommonInfo`、两种钱包类通过 `Protoutils.createProtoMessages` 注册后反射，不能只查模块公开导出。框架升级时按 `System.register` 依赖定位模块并核对描述符（不要按目录哈希）。快照含 `FeatureBuy`、配置项、钱包、列表、集合和 nullable 包装；生成器递归导出实际引用的类型。
- 实测坐标：65/74/104 的 `rs.sspt=1` 是 `map<int32, ScalarPositionTransformation>`，值为 `int32 op=1, np=2`（两个 varint）。75/106/127/1508783 的 `rs.espt` 分别是 2/3/1/2，值为 `repeated int32 op=1, np=2`（两个 packed 列表）。六款补采游戏都已按本游戏的 Spin 原文与同一 `sid` 的历史逐项对照。新游戏未取得原文时仍标注推断。
- 服务器可发送装饰器未注册的字段。按消息类型补齐：48 `fs.lwm=4`、`fs.nk=6`、顶层 `sc=108`，65 顶层 `wm=113`、`lwa=114`，74 顶层 `lwa=114`，75 顶层 `sc=121`，104 `rs.sspt=1`，1508783 顶层 `twbm=117`。静态声明和抓包冲突时停止导出，不覆盖真实声明。

## 校验与证据边界

- `verify_testdata.mjs [--proto dir] [--testdata dir]` 遍历 `<gid>-*.json` 的 `groups[].bd[].gd`，只对实际事务响应检查根字段，再递归检查 map、列表、nullable 和嵌套对象。不准用请求、其他子消息的同名字段抵消缺项。BetHistory 额外字段按游戏记录；如果响应已经声明同名字段，仍核对其类型。另检查 Spin 请求及 GameInfo 结构。解析用 `keepCase: true` 保留 `__value`，用 `resolveAll()` 解析类型和 packed 编码。
- 127 顶层 `wire124=124` 是实际出现的 varint，仅按 `uint64` 保留原值；样本仅见 1，不能据此确定是 bool、整数还是枚举。`rs=117` 内只观察到 1/2/3，历史 `rs.rnebk` 均为空，未分配编号；出现非空值时校验报错。不要把顶层 124 当作 `rs` 子字段。
- 原试玩采样使用 `slot-autospin` 的试玩队列和独立临时目录，不覆盖既有 `testData`。在关闭页面前保存响应与同局历史，匹配 `/v4/Spin` 路径时忽略大小写（75 是 `/v4/spin`）。仅保留响应，不导出请求凭据。更新协议后执行 `npm run proto:slots`、`npm run typecheck` 并回放对应样本。
- 字段取证：在下述响应校验命令上追加 `--history slots/testData/1508783-7.json --field rs.espt --field twbm`（换成对应游戏的历史文件与字段）。按 `sid` 对比实际解码值，map 键顺序不影响值比较，数组顺序必须相同。`--history`、`--field`、`--response-wire` 可重复。仅适用于与 `gd` 同形的字段。缺少同局历史、值不一致或任一路径只有缺省/空值时校验失败。未知编号先由递归校验定位，在临时 proto 中验证候选，不能把候选当成实测结果。
- 135 用 `doc135/script/traffic-135.json` 校验真实 `GameInfo/Get`、`Spin` 请求及响应。其他游戏可导出浏览器现有 `/v4/Spin` 的二进制响应，再用 `verify_proto.mjs --proto ... --response-type ... --response-wire file.bin --pos-raw N` 校验。`N` 使用该会话实际验证的值，多个响应文件可重复传 `--response-wire`。也可传 `--response-hex` 校验明文。校验会递归报告未知的字段号与 wire type，路径包含 map 的 `key`、`value`。默认要求逐字节一致，显式开启 `--allow-map-reordering` 时只允许 map 条目换序，普通 `repeated` 顺序仍参与比较。
