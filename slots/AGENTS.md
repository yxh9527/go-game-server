# slots 开发规则

本目录（`slots/`）是**独立的 PG 电子（Slot）游戏服务**：独立进程、独立入口、独立 HTTP 服务与公共核心层 `slots/src/core/`，不并入 `game-server`，不是 `game-server` 的游戏模块，也不能放进 `game-server/src/games/` 或套用 `core/slots`（那是 game-server 内的 SlotsGame 抽象）。除 `shared/` 下的无状态公共库（如 `shared/pg-slot-wire.ts`、`shared/logger.ts`、`shared/http-release.ts`、`shared/service-release.ts`）外，不共享服务运行时、不共享房间/座位/钱包进程内状态。与 hall、game-server、match 等服务的协作只通过网络协议和仓库既有 RPC/数据接口完成；`slots/src/core/` 只服务 slots 自身，不反向依赖 game-server。

本文件是 `slots/` 的专用规则；未提及处遵守根 `AGENTS.md` 和 `doc/开发规则.md`。与本文件冲突时，优先遵守根规则中的资金、协议与安全约束；但每个游戏目录必须保留 `logicTest.ts` 是本目录的明确约定（见下文），优先于“业务 `src/` 内不放测试文件”的通用条款，且该文件由 slots 自己的校验入口运行，不放入根 `test/` 的自动收集范围。

服务接入与联调先读 [slots 独立服务与 RPC](docs/slots.md)。通用流程、RPC 字段、资金确认与部署边界统一维护在该文档；各游戏的 `docs/玩法/<gameId>/` 只补充客户端协议和玩法差异，不复制通用合同。

## 目录结构

```text
slots/
  AGENTS.md
  docs/                         玩法资料（中文 Paytable / Rules / 协议）
    slots.md                    独立服务、整局生命周期、资金与历史 RPC 合同
    玩法/<gameId>/              paytable.md、rules.md、protocol.md、select.md、图片
  proto/<gameId>.proto          PG 游戏 protobuf 定义（由客户端静态资源导出，协议唯一来源）
  testData/                     真实抓包、试玩数据与 init_<gameId>.json 初盘面（只读参考，不直接作为线上状态）
  tests/                        测试脚本：RTP 验证与其他测试脚本（不进入生产包）
  src/
    boot.ts                     独立服务入口：logger、HTTP 服务、loader、信号退出
    proto/<gameId>.ts           由 slots/proto/<gameId>.proto 用 protobuf-ts 自动生成，禁止手改
    core/                       公共逻辑基类与通用辅助工具（见下）
      baseLogic.ts              所有游戏 logic 的基类/统一契约
    http/                       HTTP 入站/出站适配（路由、编解码、鉴权、错误映射）
    rpc/                        PG 专用合同、环境入口、dev 与 prod 适配
    session/                    整局推进、玩家锁、Redis 和到期结清
    games/                      每个游戏一个目录（见下）
      <拼音首字母>_<gameId>/
        config.ts               必选：游戏配置
        logic.ts                必选：游戏逻辑
        logicTest.ts            必选：继承 logic，用 testData 做回放测试
        utils.ts                可选：本游戏专用纯工具
```

`src/games/` 只放具体游戏目录。公共逻辑基类与通用辅助工具统一放 `slots/src/core/`（见下文），HTTP/发布/会话/资金等服务级适配放 `slots/src/` 其他子目录（如 `http/`、`release/`、`session/`、`wallet/`）；不得为了“以后复用”提前拆分空目录或把具体游戏规则放回公共层。

## 公共核心 core/

`slots/src/core/` 存放整个独立服务复用的逻辑基础设施，至少包含：

- `baseLogic.ts`：所有游戏的公共基类/统一契约（spin 受理、协议无关的状态推进、结果返回、错误与依赖注入约定）。每个游戏目录的 `logic.ts` 必须继承或实现 `core/baseLogic.ts` 定义的接口，不得各自发明另一套生命周期、结果结构或扣款/派彩调用方式。公共基类只描述与具体游戏无关的流程，具体游戏的符号表、赔率、状态和结算规则仍留在各自目录的 `config.ts`/`logic.ts`。
- 其他通用辅助工具：金额/精度处理、随机源接口、校验、错误模型、协议无关的数据整形、版本/配置辅助等，优先放在 `core/` 下的独立文件或子目录中集中实现。判断标准：跨两个及以上游戏复用、或不含具体游戏规则的公共能力放 `core/`；单一游戏专用逻辑放该游戏的 `utils.ts`。
- `core/` 保持无状态、无 I/O：不创建连接、不读 `process.env`、不依赖时钟/全局容器、不在模块顶层保存请求或对局数据。日志、HTTP、资金和存储能力由服务层通过依赖注入传给 `baseLogic` 及各游戏逻辑。
- `core/` 属于版本化热更新依赖链：改动会被所有游戏共享，必须同时验证使用该基类的游戏，禁止在 `core/` 中写某个游戏的专属分支或游戏 ID 判断。

## 协议与 TS 生成（protobuf-ts）

- `slots/proto/<gameId>.proto` 是协议唯一来源；对应的 TypeScript 类型和编解码代码必须由标准工具 **`protoc` + `@protobuf-ts/plugin`** 直接生成到 `slots/src/proto/<gameId>.ts`，运行时使用 `@protobuf-ts/runtime`。生成命令：`npm run proto:slots`（`tools/generate-slot-proto-ts.ts` 只是逐个 proto 调用 `protoc` 的薄封装，不得在其中拼接消息接口或 descriptor）。
- **禁止**手写/手动拼接 proto 对应的 TS interface、descriptor 或 codec；**禁止**使用 `protobufjs` 在运行时读取 `.proto`（`loadSync`/`Root.fromJSON` 等）或自行维护另一份协议镜像。`slots/src/proto/` 只放生成文件，不放手写 `codec.ts`；生成文件带 `@generated` 头，只能重新生成，不得手改。
- 每个 proto 是独立的 PG 游戏协议包（多个游戏共用 `pg.slot` 包名和消息名），`protoc` 必须**按单个 proto 文件**调用，不能把所有 proto 合并成一次编译；生成器逐个执行并清理过期生成物。
- 传输层 PG wire 字节置换仍由 `shared/pg-slot-wire.ts` 负责（作用于 protobuf 明文字节）；HTTP 层用生成的 `MessageType` 编解码（如 `toBinary`/`fromBinary`）。`logic.ts` 只消费已解码的生成类型对象，不接触 protobuf 字节或 wire。
- 新增或更新协议：先用 `pg-slot-proto` 技能从客户端静态资源导出 `.proto` 并同步 `slots/docs/玩法/<gameId>/protocol.md`，再运行 `npm run proto:slots` 重新生成，最后运行 `npm run typecheck` 与对应游戏 `logicTest.ts`/`slots/tests/` 回放。不得绕过生成步骤直接改 `slots/src/proto/`。

## 游戏目录命名

- 目录名 = **中文游戏名的拼音首字母（小写） + `_` + 游戏 ID**，例如：
  - `135` 赏金大对决 → `sjddj_135`
  - `54` 赏金船长 → `sjcz_54`
  - `65` 麻将胡了 → `mjhl_65`
  - `74` 麻将胡了2 → `mjhl_74`
  - `84` 赏金女王 → `sjnw_84`
  - `104` 亡灵大盗 → `wldd_104`
  - `60` 爱尔兰精灵 → `aeljl_60`
  - `1312883` 黄金摇钱树 → `hjyqs_1312883`
  - `1451122` 寻龙探宝 2 → `xltb_1451122`
- 中文名、游戏 ID 的唯一来源是 `slots/testData/elec_game_names.csv`（第三列中文游戏名、第一列游戏 ID）；不得使用英文名、自造译名或缩写。中文名中的数字、英文和符号（如 `2`、`#3258`）不进入首字母缩写，由末尾游戏 ID 区分。目录名必须匹配 `^[a-z]+_[0-9]+$`，且下划线后的数字等于游戏 ID。
- 目录名一旦发布不得修改或复用；改名会破坏热更新依赖追踪和外部路由。新增游戏先确认游戏 ID 与中文名，再建目录。

## 函数注释

- `slots/` 自有 TypeScript 源码中的具名函数和类方法（含私有、受保护和覆写方法）必须在定义上方写中文注释。匿名箭头函数和内联回调不要求单独写注释；生成文件不手改。
- 注释说明函数职责；有金额单位、状态变化、副作用或关键约束时一并说明，不照抄函数名或参数类型。修改函数行为时同步更新注释。

## 初盘面数据

- `testData/init_<gameId>.json` 是线上抓取的初盘面响应，用于**未玩过或没有历史数据时**的初始展示。
- 每个游戏把对应初盘面写入 `config.ts` 的 `initial`，由 `logic.gameInfo` 在无前驱状态时返回（保留 `rl`、`orl`、`ssb`、`ss` 等初盘字段）；已有局状态或历史数据时按实际状态返回。
- 初盘面仅用于展示，不参与扣款、开奖、派彩或历史结算；运行时不读取 `testData`。

## 每个游戏的三个关键文件

每个游戏目录必须包含且只包含下列三个核心文件（另可按需加 `utils.ts`）：

### `config.ts` — 配置

- 纯数据与类型声明：游戏 ID、协议标识（slug、端点/方法标识）、下注档位、符号/线/ways 表、赔率/倍率、免费局、状态枚举与阈值、出站依赖配置等。
- 默认导出或 `export const config` 形式的不可变配置；金额使用整数最小单位或明确倍率整数，禁止用浮点数累乘后直接结算。
- 不读环境变量、不读文件、不建连接、不读时钟/随机数、不包含闭包或运行态缓存。环境差异由服务层注入或在公共配置提供。

### `logic.ts` — 游戏逻辑

- 实现该游戏的核心规则：基于 `slots/src/core/baseLogic.ts` 的统一契约（继承或实现其接口），完成投注校验（只依赖服务层传入的可信配置与请求）、spin 状态推进（含 `st=1` 付费主 spin、免费/续转/乘数/奖励阶段）、胜负判定、中奖明细与派彩动作生成。
- 只依赖 `config.ts` 和无状态的纯工具；通过入参或注入的 `deps` 获得随机源、日志、资金/存储接口。**不得**直接 `fetch`/`http`、读写文件、建连接、读 `process.env`、直接用 `console.*` 或访问 `Date.now()`/`Math.random()` 作为不可复现行为。
- 模块顶层不得持有可变的对局/玩家状态；单局状态显式放在入参、上下文或由服务层保存。同一请求 + 同一随机源应可复现；服务端是输赢结果唯一来源，不信任客户端结果字段。
- 按 PG 协议：`id` 链上一把 `sid`，同一局多把 spin 共享 `psid`，只有 `st=1` 的主 spin 扣费；`logic.ts` 消费 `slots/src/proto/<gameId>.ts` 生成的解码类型对象，不处理 wire 字节、protobuf 编码或 HTTP 路由。传输层字节变换统一使用 `shared/pg-slot-wire.ts` 或服务层统一实现，禁止在游戏目录复制/改写。
- 输出明确的业务结果（响应业务字段、扣款/派彩动作、下一状态/局状态、错误码），由服务层负责编码、落账和响应。游戏目录不做资金记账的最终确认。
- `genSymbol`：每个游戏的 `Logic` 必须提供可由 `LogicTest` 覆写的符号生成方法。仅根据当前玩法状态与注入的随机源生成符号，不计算中奖或拼装响应。每把 spin 先生成判奖所需的全部盘面（多盘玩法也一样），再用这些盘面判奖、推进状态并补齐响应字段。
- `genRecord`：每个游戏的 `Logic` 必须提供逐把历史记录生成方法。从已结算的 Spin 响应及服务层传入的投注时间生成一条 `bd[]` 记录（含 `tid`、`tba`、`twla`、`bl`、`bt`、`gd`），不重新开奖、计奖或扣付。历史接口和 `LogicTest` 必须共用此方法，不能各自拼装记录。

### `logicTest.ts` — 继承 logic 的回放测试

- 每个游戏必备，**继承本游戏 `logic.ts` 导出的逻辑类**（`logic.ts` 的类继承 `core/baseLogic.ts`，`logicTest.ts` 再继承该游戏的 logic 类）。测试通过继承复用真实规则，只在测试子类中覆写/注入随机源、时钟、外部依赖和断言钩子，**不得复制一份规则实现或用测试专用逻辑替代正式 logic**；正式 logic 的行为变更必须能在 testData 回放中体现。
- **testData 回放**：读取 `slots/testData/<gameId>-*.json`，按局内顺序及 `sid`/`psid` 关系回放。测试子类覆写 `genSymbol`，只从样本注入盘面符号；投注参数、编号、时间和初始钱包等作为请求或外部上下文提供，不把样本的中奖明细、派彩、倍率或计数器当成逻辑输入。下一把使用上一次由正式逻辑生成的状态。
- **严格对拍**：先走正式 Spin 逻辑重算响应，再用 `genRecord` 生成逐把历史，对完整样本用 `assert.deepStrictEqual` 比较整条 `bd`（包括完整 `gd`），并核对局级金额与状态链。断言必须标明样本文件和 `sid`，便于定位不一致。缺页时仍严格比较可重建的字段，明确排除依赖缺失前置状态的字段，不从预期结果反填或伪造状态。
- 同时覆盖固定随机源下的正常 spin、各下注档位、边界与非法输入、线/ways/特殊符号、wild/scatter/免费局/乘数/奖励阶段状态链、重放/幂等语义；真实数据与逻辑不一致时先核对协议/抓包口径，再修 logic，禁止只改断言掩盖规则错误。
- 必须能离线运行（无网络、无环境变量、无真实钱包/数据库依赖），不修改 `slots/testData/` 原始文件；新增回放样本按 `<gameId>-<序号>.json` 放入 `slots/testData/`。失败以非零退出，运行方式：
  `node --import tsx slots/src/games/<目录名>/logicTest.ts`
- 只测规则与配置，不测端口、真实资金或线上网络；服务层 HTTP/热更新/日志测试另放服务级测试。继承链必须保持 `BaseLogic → 本游戏 Logic → LogicTest`，禁止测试类直接绕过正式 logic 自写一套结算。

### `utils.ts` — 可选

- 只放本游戏专用的纯函数或常量；通用基类/工具放 `slots/src/core/`，跨服务无状态库放 `shared/`，wire 编解码放服务层或 `shared/`。不得在这里复制 `core/` 已提供的公共能力，也不得重新实现 `logicTest` 已覆盖的核心规则分支。

## 测试目录 tests/

`slots/tests/` 存放**测试脚本**（不是业务代码，不进入生产包）：

- **RTP 验证**：对游戏在不同下注档位、免费局/奖励规则下的长期回报率进行统计验证。必须直接用继承/调用正式 `logic.ts` 的规则实现（固定种子可复现或足够大样本），输出样本量、总下注、总派彩、RTP 及与配置目标 RTP 的偏差，不以手写假数据代替；统计结果仅作规则回归/配置校对，未接入正式业务前不得当作线上运营赔率承诺。
- **其他测试脚本**：协议回放/对拍、批量 spin 压力与性能、金额守恒、幂等/重试、服务级 HTTP/热更新/日志冒烟、跨游戏共享 `core/` 回归等。脚本可按模块拆分，命名体现用途。
- 规则与断言复用正式 `logic`/`config` 和 `testData`，不复制规则；不得连接生产钱包、数据库、logServer；不修改 `slots/testData/` 原始数据。需要固定样本时可生成临时数据或使用 `slots/tests/fixtures/`。
- 运行方式统一从仓库根目录执行，例如 `node --import tsx slots/tests/<脚本>.ts`；RTP 等耗时脚本应支持参数化样本数并给出明确退出码，不能无限运行。
- `slots/src/games/<目录>/logicTest.ts` 负责单游戏**规则自测与 testData 回放**（继承本游戏 logic）；`slots/tests/` 放 RTP 等统计/集成/脚本化测试。两者不得混放；生产构建必须排除 `slots/tests/`（以及 `testData/`、`docs/`）。

## 服务入口与模块边界

- `slots/src/boot.ts` 是唯一服务入口：创建 logger、创建 HTTP 服务、注册按版本加载的逻辑、启动加载器、处理进程信号并正常退出。游戏目录不得创建监听端口、定时器或进程级单例。
- 独立服务启动/构建/部署必须接入仓库根流程：`package.json` 的 workspace/scripts、`scripts/build-prod.ts`、`scripts/prod.ts`、`ecosystem.config.ts`、`scripts/game-release-impact.ts`/`release:impact` 清单；不能只在 `slots/` 内跑通而绕过生产打包和版本发布。
- 启动入口不监听源码改动自动重启；热更新通过版本发布完成（见下）。

## 热更新

- 沿用仓库既有的不可变版本发布：`GOGAME_GAME_RELEASES` 指向版本目录，`active` 文件原子切换版本；禁止直接覆盖运行目录中的 `.ts`/`.js`/`.jsc`。每个版本 ID 对应不可变内容，修复用新 ID。`core/baseLogic.ts` 及 `core/` 工具和游戏目录一样进入版本化依赖链，修改公共基类视为影响所有已接入游戏。
- 服务入口对整个 HTTP 处理器使用 `shared/http-release.ts` 的 `releaseHttpHandler`（或等价的 `shared/service-release.ts` `createServiceRelease`）按请求选版；游戏模块必须进入版本化依赖链（经动态加载/`globalThis.importEx` 体系），不能静态固定到常驻模块。
- **spin 级版本固定**：受理一个新的 spin 请求时选定当前生效版本，直到该请求的扣款、结算、响应完成都用同一版本；已受理的 spin 不因切版或回滚更换规则。同一局的后续 spin/免费状态若依赖旧版规则，必须由兼容逻辑完成，或按维护发布等待该局/该玩家结束；不能热切出破坏进行中局权益的算法。分次购票、兑奖等有既购权益的操作不能因切换版本改变结果。
- 模块顶层不得创建连接、监听器、定时器、随机状态或全局缓存；版本切换不得重建 HTTP 端口、logServer 连接、钱包/存储连接和进行中的会话/局状态。资金账本、幂等记录、会话与未结算免费局状态必须持久化在服务层/权威存储，切换版本后不丢失、不重复扣付。
- 发布前用 `npm run release:impact -- <当前生效产物目录> <候选产物目录>` 预检；涉及协议、资金接口、常驻连接、入口或环境变量变化时走维护发布，不做热更新。回滚只改 `active` 指针，不删除仍可能被在途请求引用的旧版本。

## 日志（logServer）

- `slots/src/boot.ts` 启动时调用 `createServiceLogger("slots")`（多实例时传 `instanceId`）；只建立这一个 logger，并把它注入 HTTP 层、loader、会话和游戏调用上下文。业务模块不得自行创建日志连接，也不得用裸 `console.*` 替代正式日志。
- 正常停止流程执行 `await closeLog()`；日志默认上报 `LOG_SERVER_URL`（默认 `ws://127.0.0.1:9703`），不可达时按共享 `LogServerStream` 的缓冲策略处理，业务不得阻塞等待日志送达。
- 必须记录：服务启动/停止、版本加载与切换、每次 HTTP 进出摘要、spin 摘要（受理、扣款/结算结果、错误码、耗时）、资金/存储失败与重试、未捕获错误。入站/出站日志带 `requestId`、`gameId`、路径/端点、状态码、耗时、字节数和必要的 `spinId`/`psid`；高频细节用 `debug`，异常用 `error` 并传入 `Error` 对象。
- 禁止记录 token、`atk`、cookie、密码、签名密钥、完整凭证和完整敏感报文；线上报文抓取只在 `debug` 采样并脱敏/限长。日志不能替代资金账本、注单、审计或事务确认；资金结果以权威接口/存储为准。

## HTTP 进出

- 入站请求全部经过 `slots/src/http/` 统一管线：路由 → 请求体上限/超时 → 会话与代理/权限校验 → 解码（PG wire 变换统一走 `shared/pg-slot-wire.ts`，明文 protobuf 使用 `slots/src/proto/<gameId>.ts` 生成的 `MessageType`，不得用 `protobufjs` 动态加载 `.proto`）→ 业务字段校验 → 幂等检查/锁定受理版本 → 调用游戏 `logic` → 资金结算 → 编码响应 → 进出日志。游戏 `logic.ts`/`config.ts` 不接触 `req`/`res`、URL 或 HTTP 细节。
- 路由与消息方法以 `slots/proto/<gameId>.proto`、`slots/docs/玩法/<gameId>/protocol.md` 和客户端实际契约为准；先查 `static/client/slots` 与已落库抓包，不修改原版客户端来适配服务端。不能把 mock-server 当作协议标准。
- 出站请求（钱包、data-center、会话、外部游戏 API 等）统一走服务层适配器：显式超时、有限重试、幂等键、错误分类和日志；资金操作禁止无条件重试，必须按幂等查询/原请求结果处理，失败不能伪造成功或重复扣款/派彩。缺正式适配器时生产必须失败；本地模拟只放 `cache/`，不得放入 `slots/src/`。
- 输入校验失败、协议错误、资金失败、超时返回统一错误模型和协议错误码，不向客户端泄露内部堆栈；详细错误带 `requestId` 写入日志。请求体大小、字段长度、数值范围、下注档位必须显式校验；金额按整数最小单位处理，避免浮点误差。
- 每个 HTTP 请求在受理时确定并记录使用的发布版本；处理中不切换版本。响应构造只使用业务结果为唯一来源，不能重放旧响应或跳过资金确认。

## 本地试玩排障（48 已实测）

- **必须打开完整 URL，不能用简短的 `/` 或 `/48`**：本地壳跳转只补 `ot`、`l`、`btt`，不会补 `or`。缺少 `or` 时客户端拿不到正确 origin，会话签名校验失败并卡死。48 实际可用地址为 `http://127.0.0.1:9748/48/index.html?ot=local&l=zh&btt=2&or=%2F%2F127.0.0.1%3A9748`（`or` 的值是两个斜杠加当前 `host`，URL 编码为 `%2F%2F127.0.0.1%3A9748`）。
- **接口地址被改成 `api.`**：原版壳可能替换主机首段，而不只是加前缀。例如 `http://127.0.0.1:9748` 会派生出 `https://api.0.0.1:9748`；直接删 `api.` 仍不是原地址。先在有头浏览器确认请求的实际地址。仅在本地开发入口，把明确匹配的本机派生 API 地址还原到 `location.origin`，保留路径和查询串；须在 `new Request` 等浏览器 URL 解析前处理。不要改原版静态包、`autospin`、生产入口或其他域名的请求。
- **登录 HTTP 200，加载停在“完成”**：48 实测接口可达后，仍会因 `verifySession` 返回的 `dt.ioph` 与当前会话不匹配而卡死。不要给会话校验字段填随机占位值，也不要以 HTTP 200 判定登录成功。优先检查是否使用授权的测试会话签发服务，以及入口域名、游戏 ID 和登录参数是否与签发环境一致；本地没有受支持的签发能力时，使用正式试玩入口验证原版客户端，不关闭或跳过会话校验。
- **验收**：用有头浏览器确认出现“开始”，点击进入游戏并实际旋转一把，核对 `Spin` 回包、客户端盘面和余额。仅看到进度完成、初盘返回或脚本发包成功，不算客户端联调通过。

## 资金、状态与安全

- 一次付费是一整局。`doSpin` 校验后一次生成主旋转、免费旋转和全部加转，先持久化完整候选与资金意图，确认扣款和整局奖池额度后才能下发第一把。`doSpinFree` 只按 `sid` 和锁定的档位逐把读取，不再开奖、扣款或抽奖池。沿用原有客户端端点。
- PG 专用 RPC 合同、门面和生产适配在 `slots/src/rpc/`，开发模拟在 `cache/slots/`。独立使用 `doSlotbet`，不要复用旧的 `SlotsDoBet` / `SlotsDoBetFree`。`userId`、`agentId`、`currencyType` 来自可信 RPC。按身份、游戏、局号和阶段幂等；仅奖池明确拒绝且未扣款时允许 `retrySpin` 换局号重算整局，`retryDoBet` 首次请求后最多重试 50 次。资金超时先查原交易，禁止按拒付重抽。末把结清剩余奖金并记录整局历史。
- **玩家余额不足不重试。** 付费前余额不足直接返回 `INSUFFICIENT_BALANCE`，不开奖、不发下注 RPC。若扣款时资金端明确拒绝（`REJECTED`、业务码 `9`），恢复原局快照并立即返回同一错误，不重抽、不进入后台补扣。只有奖池明确拒绝（业务码 `8`）才适用 50 次重试上限。
- `slots/src/rpc/types.ts` 是各玩法共用的 `SlotsRpc` 合同。`dev.ts` 和 `prod.ts` 必须同时实现 `getUser`、`doSlotbet`、`confirmSlotbet`、`history` 和 `summary`；`index.ts` 选择环境。开发数据源放 `cache/slots/`，正式环境禁止回退到开发数据源。
- 历史只展示已结清的整局。`history` 按局分页，`summary` 按同一可信身份和时间范围统计全部已结清局，不受分页影响。次数按逐把明细计算，扣费和派彩按整局计算，不能重复累计。HTTP 仅做协议转换，不读取内存账本、不写第二份历史、不翻页拼汇总。新增玩法复用上述接口，只定制 `genRecord` 和展示字段。
- 多实例共享 Redis 玩家锁、在途局和到期索引。付费局未走完（含退出）须在 5 分钟内自动结算；刷新、重连、请求重发不延长期限，不得用 Redis 过期代替结算。Linux 正式进程可复用监听端口。开发环境和 `logicTest` 使用 `cache/` 的内存存储；回放不连接 Redis、不进资金重抽。
- **choice 按玩法接入**：只有存在选择的游戏才实现，按其规则确定可选项、是否需逐分支预生成并写入 Redis、30 秒超时后的选择及派彩。多分支需在付费时覆盖最大可能赔付，最终只结算选中分支。48 无 choice，不增加选择接口、计时器或默认选项。
- 玩家会话、余额、局状态、免费局、幂等记录和未完成资金动作保存在服务层或权威存储，不能只放游戏模块内存；独立服务的实例重启/版本切换后，已受理 spin 的完成责任必须仍可追溯。
- 免费/续转 spin、乘数/奖励状态按 `psid`/局关联，不能在未获得付费主 spin 的情况下扣费；历史记录、返奖明细与审计字段（如校验串）在规则定义内保留。
- 随机源由服务层注入，线上使用安全随机数并保留必要审计信息；测试使用固定种子。不得让客户端提供或修改结果、赔付金额和随机数。
- 遵守根 `doc/开发规则.md` 的资金、注单、ES/Redis 访问边界：不直连 MySQL/ES，正式历史经既有统一 data-center 路径；开发模拟只能在 `cache/`，生产缺权威能力必须明确失败。

## 验证与提交流程

1. 新增或修改一个游戏：先读 `slots/docs/玩法/<gameId>/`、`slots/proto/<gameId>.proto`、`slots/testData/` 与对应客户端静态资源，确认规则和字段；更新 proto/文档导出后运行 `npm run proto:slots` 重新生成 `slots/src/proto/<gameId>.ts`，再在 `slots/src/core/baseLogic.ts` 契约下改 `config.ts`、`logic.ts`，并同步更新 `logicTest.ts`。修改 `core/` 公共基类或工具时，运行所有依赖它的游戏 `logicTest.ts`；生成器只允许调用 protobuf-ts 插件，不手写协议类型。
2. 每个游戏的改动至少运行自己的 `logicTest.ts`（含 `slots/testData/` 回放）；涉及规则数值/赔率/免费局或随机分布时运行 `slots/tests/` 对应 RTP 测试；涉及服务层时运行对应的 HTTP/热更新/日志测试。根 `npm run typecheck` 覆盖 `slots/**/*.ts`；生产改动跑 `npm run build:prod`（或 `build:prodJs`）和 `npm run release:impact` 校验，确认 `slots/tests/` 未进入生产包。
3. 需要人工核对时以实际客户端和真实抓包为准（`slots/testData`、`docs/玩法`），不要用 mock-server 作为协议或上线标准。`core/baseLogic.ts` 的接口变更需同步更新所有游戏 `logic.ts` 与 `logicTest.ts`，不得留下两套生命周期。
4. 资金、协议、热更新或跨服务边界相关改动必须说明影响范围与未接入的外部能力，不得用假数据、占位接口或静默降级宣称完成。
