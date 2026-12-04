# TypeScript 源码与 CJS 部署

2026-12-01，按用户要求将自有源码迁为 TypeScript，并适配运行时/生产模块编译。重新检查确认：此前虽然补充了部分接口并通过全项目 tsc，但大量函数参数、动态导入和游戏状态仍失去类型约束，迁移并未完成。不能以扩展名或宽松模式 tsc 通过作为完整迁移的依据。最新可复现盘点见 [TypeScript类型质量盘点.md](TypeScript类型质量盘点.md)。

## 源码范围

- hall、game-server、match、client-web、shared：`.ts`。
- 开发模拟 cache、启动器、测试与资源同步脚本：`.ts/.mts`；CommonJS 部署及运行时工具：`.cts`。
- 集中配置：`ecosystem.config.cts`；根 `ecosystem.config.cjs` 只有转发 require，用于 PM2 支持的文件后缀。
- 原版 static、node_modules 和下载的 `tools/migration-candidate` 客户端资源不转换，也不编辑其业务代码。
- doc/待应用 是待应用到其他仓库的既有补丁/哈希包，不因本次源码重命名修改其有效载荷或哈希。

TypeScript 编译器固定 5.9.3，类型声明安装在根 devDependencies。Node.js 要求 24.14.1+，与 Docker 的构建/运行版本一致。Node 直接运行可擦除类型的源码，不在 node_modules 下加载 TypeScript 源包，也不使用 ts-node、tsx 或路径别名。

## 类型检查

```sh
npm ci
npm run typecheck
npm run audit:types
npm test
npm run build:prod
```

tsconfig.json 包含服务、共享、cache、测试、脚本、部署工具和自有 tools。noEmit、NodeNext、verbatimModuleSyntax、erasableSyntaxOnly 启用；源码显式 `.ts/.mts/.cts` 导入。测试替身、原版浏览器 VM 以及可扩展游戏/热模块边界保留显式 any；当前为渐进类型方案，strict 尚未全开，不宣称已消除全部动态类型。没有通过 @ts-nocheck、@ts-ignore 或关闭 tsc 绕过错误。

`shared/types.ts` 定义 ServiceConfig、GameServerNode、GameRegistry、GameRuntime、GameTable、GameSession、RoomConfig、FinanceOperation、RoundFinanceState 等。协议边界先做既有运行时校验，再使用类型合同；类型断言不替代鉴权、资金校验或状态确认。

本轮补充了游戏钩子的 GameContext、TableIO、RoomConfig 和消息号参数类型，RPC 的实际 TypeScript 接口及网关 implements 检查，消息帧的输入/返回类型、JSON 载荷类型守卫，以及金额校验的 unknown 收窄。独立 tsconfig.strict-core.json 对基础游戏合同、消息帧、房间注册、金额校验、RPC 合同及大厅参数解析执行 strict 检查；npm run typecheck 会同时运行全仓兼容检查和此严格检查，生产构建也执行两者。尚未把所有玩法、比赛和 RPC 实现纳入 strict。

GameContext 中沿用的 GameTable/PlayerSession 仍存在旧扩展 any。rel() 已支持以 `rel<typeof import('./hand.ts')>(...)` 保留模块类型，本轮接入了 35 处牌型/比赛辅助调用；仅做类型导入，运行时仍经过原版本化热加载器。尚未转换的调用保留动态兼容返回，因此接口文件的存在不代表全部字段和调用已经安全。剩余模块必须按实际状态继续收紧，不能通过批量补 any、强制断言或取消检查掩盖问题。测试专用 fixtureGameContext 只用于刻意缺省/非法的单元测试依赖，不作为业务实现的转换工具。

后续补充的严格检查范围包括德州、炸金花、牛牛、三公、十三水、21 点和麻将牌型；麻将牌墙与配置；麻将、三公、十三水结算辅助；比赛排期、奖励校验、状态流转、错误及常驻定时器；大厅人数计算、浏览器对外地址配置。牌型结果、推荐牌组、番型、转账对象、奖金分配结果和赛程字段均由实际函数使用，不是另放一份未接入业务的类型声明。范围以 tsconfig.strict-core.json 为准，全仓仍未全部开启 strict。

三公进一步接入独立的 SgayTable、SgayHand、SgayPlayer、SgayRules、请求与结算/回放 DTO。引擎、SgayGame 入口、机器人决策、配置及 cache 中的开发回放均实际使用这些合同；状态没有 RoomState 的 any 扩展索引。结算以类型守卫确认所有下注已完成，资金计算使用已收窄的数值；客户端动作仍按 unknown 输入运行原有校验。共享玩家展示、机器人抽样和配置加载同步纳入严格检查，三公批次明确纳入的文件达到 44 个。开发回放实现也由类型测试对照引擎使用的合同检查。生产构建仍剔除 cache，不增加生产对开发代码的静态依赖。

牛牛继续接入 NiuniuTable、NiuniuHand、NiuniuPlayer、NiuniuAutoRequest 和结算/回放合同，覆盖配置、引擎、机器人、NiuniuGame 入口和开发回放，严格项目扩大到 50 个文件。抢庄、定庄、下注和亮牌阶段有明确联合类型；客户端操作值以 unknown 输入并按原边界校验。普通、全盲和癞子玩法保留原赔付优先级、开局筹码上限及旧回放显示转换。自动策略额外保留原生请求扩展为 unknown，已知倍数和止盈止损字段有具体类型，开关策略不会操作资金。

炸金花继续接入 ZjhTable、ZjhSeat、ZjhPlayer、ZjhHand、比牌暂停及动作/结算/回放合同，引擎、ZjhGame 入口、机器人、配置和开发回放均使用这些类型。开局通过 Object.assign 初始化原座位，手牌与统计仍持有同一批对象；比牌动画暂停、私有牌可见范围、离座结算及旧回放昵称兼容保持原路径。共享边池使用贡献、玩家和牌型泛型，德州和炸金花的调用均接入类型化热导入。strict 明确纳入的文件达到 57 个。测试用 fixtureGameContext 按被测入口的上下文类型推断，仍仅用于刻意缺省依赖的测试，不进入生产。

十三水继续接入 SssTable、SssHand、SssPlayer、ArrangedSssPlayer、摆牌请求、逐人比较结果及开发回放合同，覆盖配置、机器人、引擎、SssGame 入口和开发回放，strict 明确纳入的文件达到 63 个。外部摆牌先验证十三张牌的原始多重集合，再复制请求数组；结算入口以全部玩家已摆牌的守卫收窄后计算，保留原逐人比较、打枪、全垒打、马牌倍率、开局筹码上限及动画周期。机器人投影先剔除其他机器人，再读取真人方案，不读取未来牌堆。

二十一点继续接入 BlackjackTable、BlackjackRound、BlackjackPlayer、BlackjackBetHand、保险、操作事件、快照、结算和回放合同；引擎、BlackjackGame 入口、配置、机器人及开发回放纳入 strict，明确文件数达到 69。机器人概率分布及递归缓存使用数值/牌型结果类型，输入只包含已经发出的明牌。非法下注和保险参数从 unknown 校验后才参与计算，分牌/加倍继续沿用原资金路径和庄家暗牌披露时机；异步清理仍返回原任务。

赌场业务 casino.ts 与真人上庄 banker.ts 随后纳入 strict，明确文件数达到 72 个。CasinoBankerState、CasinoBankerEntry、CasinoRefund、抵押成员、待持久化记录及任务均实际用于业务；引擎、游戏入口和开发回放改为按实现类型热导入 casino/banker，保留原队列、原任务及资金防重顺序。请求金额和上庄次数以 unknown 输入，经既有范围和整数校验后再写状态，返还用途限定 down/reduce/seat。

casino/banker 通过原版本化加载器调用钱包，wallet-contract.ts 已连接实际总入口导出类型，不再独立声明一个同步 debit 结果掩盖异步可能。底层仍调用原 debit/credit/reserveCarry/releaseCarry/settleLottery，不新增账务实现或重放资金。权威钱包、总入口及房间检查范围见下文；共享 SeatGame 内部仍保留动态边界。生产仍不静态导入 cache。

共享钱包基础层随后补充 WalletSession、WalletResult、WalletMetadata、CarryRecord、CarryEntry、CarryMethods 和 RollbackSnapshot，实际接入 WalletAdapter、operations、carry、transaction-state 及开发 LocalWallet，strict 明确纳入文件达到 78 个。金额以 unknown 输入，校验安全整数后再参与计算；带入状态保留原 owner/member 的 Symbol、原凭证、原到期时间与原回执。操作结果可能重放尚未完成的 Promise，类型要求调用方等待或收窄；不会把同步回调当成同步结果的保证。

异构回执以 unknown 保存，仅在账户/币种/扣退款类型/操作身份相同的缓存边界恢复泛型结果；已确认的原金额不可变化。事务快照遍历 unknown 对象，在确认普通对象、数组、Map、Set 后恢复原属性描述符及引用，不复制牌局为 JSON；已被撤销的会话权限仍不能被回滚恢复。开发故障注入夹具单独声明允许延迟/失败的适配结果，未放宽基础金额合同。

RPC 钱包和在线钱包继续补充 CoreWallet、RpcWallet、DevelopmentWalletCommon 及权威工厂的调用合同，接入 rpcWallet.ts、OnlineWallet.ts、开发 CommonRpcDev/sharedState，strict 明确纳入文件达到 82 个。开发账户仍存于原 common 对象的 Symbol Map，余额读取仍用 revision 排除过期返回，原操作回执及带入 owner 不变。在线钱包使用无版本参数的常驻 RPC 命名空间，并在每次调用读取当前 rpcService，避免直接源码加载时分裂单例；init/close 后原 OnlineWallet 对象均读取当前绑定。persist 直接返回原适配器任务。

RPC 工厂通过原版本化加载器调用 authoritative.ts，AuthoritativeWalletFactory 已连接到实际导出的类型。生产环境将共用 common 对象视为 CashRpc 的位置仍是受信 RPC 边界，不替代传输结果的运行时校验。RpcWallet 把仅开发环境提供的 setCarryStore 声明为可选，assert/checkCashEntry 只暴露两类实现共同拥有的凭证字段，不把权威凭证误声明为本地 CarryEntry。

整局资金控制随后接入 round-types.ts 的 RoundState、FinanceRpc、请求/响应、下注、净额结算、预留和结果合同，财务路由接入 FinanceGameRoute/FinanceRouteIndex，strict 明确文件数达到 85 个。旧 shared/types 的 RoundFinanceState 改为具体 RoundState 别名，不再保留扩展 any；控制器使用原 common 对象的 WeakMap、原 round、原操作对象和原队列，超时确认仍调用 getRoundFinanceState，不生成另一笔资金身份。历史命令任务只在已有签名一致性检查后的缓存边界恢复对应结果类型；外部游戏结果以 unknown 交给原规范化 JSON 校验。

财务 RPC 传输实现仍未完成严格迁移。总入口连接着同步下注和异步回执等调用，必须保留真实返回差异，不能靠把结果强行断言为同步来通过检查。整局资金输入仍按原规则校验账户覆盖、摘要、版本和请求身份，已排队下注在等待前完成金额/区域快照。

权威钱包随后接入 authority-types.ts 的 CashIdentity、CashObservation、CachedCashAccount、CashStep、CashTransaction、AuthorityState、CashBinding 和 SeatBook，authoritative.ts 内部纳入 strict，明确文件数达到 87 个。账户、AsyncLocalStorage、绑定成员、原 tail 队列及不确定账户集合继续由原 common 对象的 Symbol 持有，交易结果保留调用方泛型；现场步骤与财务动作有明确联合类型，不用旧 any 扩展承载事务。进入写入路径时先确认受管事务及资金提供方，座位结算读取已持有的带入绑定。

此检查覆盖 Node 权威钱包内部的暂存、提交确认、回滚、带入及整局资金调用，不代表远端 cashRead/cashApply、RPC 传输或外部数据库实现已完成类型迁移。原并发版本、租约时长、请求身份、防重与提交不确定后暂停策略保留；已关闭的异步上下文不能继续写钱。

钱包总入口 index.ts 随后纳入 strict，明确文件数达到 88 个。ResolvedWallet/CreatedWallet 暴露已安装的带入接口，同时把持久化、上庄及整局资金等提供方能力保留为可选；WalletOutcome 保留直接、缺省及 PromiseLike 结果，不伪装为同步成功。内部宿主注入按既有 wallet/runtime.wallet/io.wallet 优先级解析，表元数据仍按 host.table/io.table/lotteryTable 覆盖；table Symbol 回退和开发 session-only 钱包继续复用原对象。

6 处原动态钱包热导入接入实际模块类型，座位、百人及赌场的同步流程显式读取成功字段，异步退款/派彩仍等待原任务；pending Promise 不作为已确认成功。开发类仍在原 dev 分支通过 createRequire 按需加载，以接口约束其导出，不引入生产对 cache 的静态依赖。内部钱包注入点保留受信适配断言，配置了 Lottery 的调用仍要求该提供方具备相关方法，此边界不证明调用方全仓已开启 strict。

房间公共层随后接入 room-types.ts 的 RoomLifecycle、RoomStatsTable、RoomPerson、RoomStats、RoomClosure 和退款进度类型，room-lifecycle.ts、room-features.ts 纳入 strict，明确文件数达到 91 个。19 处热导入连接生命周期和统计模块的实际导出类型，版本化加载路径保持原样。八小时期限仍从原创建时间计算，暂停只平移原游戏/机器人时钟；排行榜 Map、已离桌参与者和关闭退款账本保留原引用，重复结算仍按原期号防重。没有新增普通游戏故障恢复或资金重放。

SeatGame.createTable 使用 SeatRuntimeTable 命名返回类型，房间统计和机器人时间字段有具体定义，但该类型仍继承 GameTable 的旧扩展索引；不能把整个基类算作严格迁移完成。通用注册表、其他玩法和比赛等旧状态边界也仍需逐项收紧。

公平码与玩家面板房间记录随后接入 fair-types/fair-code、player-panel-types/player-panel-records，strict 明确文件数达到 95 个。FairProof 的常驻 Set 与 StoredFairProof 的存储数组明确区分；FairPersistence 使用原 pending Map、版本号、task、回退时刻和待发送回调队列，热更新继续等待原任务。存储期间改变旁观名单时，旧版本写入不会清除新版本待写状态；未落库前继续等待原消息屏障，未完成或未公开的牌不释放密钥。

RoomPanelTable/RoomPanelHand、结算输入和客户端行覆盖多玩法快照与旧记录读取，room-features 直接按实际导出热加载记录实现，删除原独立 RoomPanelRecorder 合同。面板继续复制允许公开的结算字段，旧记录不读取当前手牌补私牌，详情按原认证查看者显示私牌。10 处相关热导入接入实际导出。旧结算列表、存储返回及内部钱包注入属于既有受信边界，类型断言不替代运行时校验，也不新增权威公证或资金恢复能力。

共享玩家面板随后接入 shared/player-panel-types、native-player-actions 和 player-panel，strict 明确文件数达到 98 个。各玩法原行为证据以 unknown 字段进入，原整数、期号、房号及布尔标记校验收窄为具体结果；完整/不完整统计继续区分数值与 `--`。统计结果、各玩法可选计数和精简持久化 DTO 不再使用 any。共享展示合同移到 shared，游戏服按原路径重导出以兼容调用，删除独立 PanelSharedExports，4 处热导入连接共享实现的实际类型。

备注投影 NoteProjection 保留其他协议字段，姓名与备注字段允许被当前查看者替换；只遍历原公开成员列表，不修改共享广播原对象。测试覆盖部分数据仍保留已观察资金总额、隐藏不可确认行为计数，以及不同查看者备注隔离。JSON 数组解析返回 unknown[]；旧结算元素仍在受信记录边界转换，这不代表完成任意外部数据校验。

游戏服玩家面板随后接入 player-panel-service-types、player-panel 和开发 player-notes，strict 明确文件数达到 101 个。PanelSession、PanelServiceTable、RobotPanelStats、PanelReadResult、备注/礼物请求与各 RPC 动作结果进入实际实现。后端统计以 unknown 字段读取，经原安全整数、范围、分母和百分比一致性校验后再计算；旧后端只提供累计手数时仍按原兼容路径显示，不补造行为统计。2 处热导入连接实际导出；开发备注模块使用生产侧 MemoryPlayerNotesExports，并由实现及类型测试验证，避免正式构建依赖剔除的 cache 文件。开发记录读取暂以调用合同约束，历史查询实现的迁移见后续批次。

房间机器人 Map、会话备注 Map 及常驻 host 上的开发备注/免费道具计数继续复用原对象。新增回归确认服务重新创建后计数保留、不同代理隔离；远端备注写入失败不覆盖原会话缓存，非法赠送在请求远端额度前拒绝，钱包金额不变。外层 GameRuntime 的旧扩展、内部 RPC 注入、德州读取结果及受信结算元素仍是兼容边界；用户中心、开发记录读取及远端统计实现还需继续迁移。

共享历史查询随后接入 history-types/history-query，strict 明确文件数达到 103 个。原输入由 unknown 经既有整数、布尔值、币种、时间及分页规则规范化；NormalizedHistoryQuery、CanonicalHistoryQuery、HistoryResultFor、HistoryQueryState 分别约束过滤条件、缓存键、按种类校验的响应容器和常驻任务。响应只确认原 records/logs/matches/match 容器及可选总数，记录内容和分数等附加元数据保持 unknown，不借类型断言新增逐条校验的承诺。

3 处热导入连接实际历史查询导出，删除 PanelHistoryExports；玩家面板在明确的提供方边界解释其记录和分数，原生详情按账户、房间与局号匹配后交给原展示实现。pending Map、账户 owner Map、原 Promise 和返回对象不复制；缓存命中不续期，失败不缓存，滚动窗口及全房回放仍使用原规范化键和预算。新增回归覆盖跨容器缓存失效、记录字段仍未验证及失败任务释放原账户预算。用户中心展示和开发记录读取仍待迁移。

德州回放格式化随后接入 holdem-replay-types/holdem-replay-format，strict 明确文件数达到 105 个。StoredReplayPlayer、StoredReplayAction、StoredReplayHand 和 ReplayFormatTable 描述原存储合同，旧 showCards 布尔值与牌数组显式区分；ClientReplayPlayer、ReplayList、ReplayInningPlayer、ReplayDetail 约束实际客户端结果。玩家展示热导入连接实际 member 导出，直接调用及开发重导出继续使用同一格式化实现。

原动作元数据和额外存储字段保持 unknown，已结算牌数组仍由原提供方合同保证；私有能见性判断只决定披露，不等于任意 JSON 的牌面校验。原列表筛选、二十条分页、部分亮牌、手牌隐藏、详情 JSON 和旧时间线推导保持原流程。新增回归确认格式化不修改原结算记录，隐藏玩家不生成亮牌事件，旧记录只插入已经发出的公共牌街道。德州引擎和用户中心仍待继续收紧。

回放采集与存储查询随后接入 holdem-replay-store-types/store 和 cache/holdem/history，strict 明确文件数达到 108 个。ReplayCaptureSeat/Hand/Result、DevelopmentReplayHand、ReplayAccount、ReplayQueryRequest、ReplaySourceRecord、AuthorizedReplayRecord 和 ReplayReadState 进入实际实现。列表请求返回 ReplayList，详情请求返回 ReplayDetail 或 null；原 pending Map 继续持有原格式化任务，不复制状态或重放资金。2 处游戏服热导入连接实际导出，开发适配的玩家展示也连接实际 member 类型。

权限筛选继续核对玩家、代理、币种、游戏、房间以及内外局号；unknown 源记录仅在既有身份筛选后按原回放合同解释，不冒充内容的完整 JSON 校验。生产采集仍只保存当前所有者视角，移除动作中的私牌并保留公共牌；开发回放仍保留房间原强制亮牌设置。新增回归确认不同账户/币种/游戏记录被排除，采集的牌数组不随原手牌变化，原源记录保持不变。德州引擎和其他开发记录适配仍待继续迁移。

共享用户中心展示随后接入 user-center-types、user-center 和 user-center-matches，strict 明确文件数达到 111 个。UserCenterRecord/Source/Query、手牌/房间汇总/账变/比赛分支结果、比赛报名与已确认奖励视图进入实际实现，2 处大厅及游戏服热导入连接实际投影导出。旧详情额外字段保持 unknown；已结算记录与 JSON 玩家列表仍遵循原受信存储合同，不声称新增外部数据的完整校验。

战绩展示继续按玩家、代理、币种、时间、房间及局号筛选，分页结果沿用原 paged 标记，后端聚合值为零时仍保留零；当前钱包不用于补造历史余额。比赛仅统计原已支付且金额/币种回执匹配的奖励，保持原报名、复活费用和退款计算。新增回归覆盖零值聚合、已分页来源不重复切页、待支付/不匹配奖励排除及原源对象不变。游戏服报告生成/写入和开发历史读取仍未纳入本轮严格迁移。

大厅用户中心控制器随后接入 hall/user-center-types、user-center 和 projection-watch，strict 明确文件数达到 114 个。HallCenterParams/Filter、鉴权/账号资料、历史及个人资料响应、投影 generation、监听器、加载任务和错误视图用于实际实现；外部身份保留 unknown，沿原检查确认账号匹配后再查询。2 处热导入连接控制器与玩家展示实际导出，房间池暂按调用接口约束。

共享热加载器尚未纳入 strict；控制器通过原规范模块路径加载同一常驻运行时，以 HallProjectionLoader 约束投影加载结果，避免静态类型依赖扩散到未迁移实现。投影更新仍由原 runtime 状态、单一文件监听器、generation/change 及原 loading Promise 协调；旧请求不覆盖新投影，失败编辑保留旧实现并允许后续修复。新增回归确认鉴权/账户校验先于非法日期处理，失败请求不访问来源或创建投影，显式 HTTP 状态与传输错误维持原映射。记录提供方、房间池和热加载器内部仍待迁移。

游戏服用户中心报告随后接入 user-center-report-types/user-center，strict 明确文件数达到 116 个。ReportResult/Player/Extra、ReportSession/Member/Table、UserCenterReport、UserCenterReportState 和回执用于实际生成、去重、批量写入及查询；入口热导入连接实际导出。注册表包装保留泛型原表对象，host 上的原 records/outgoing Map、原 writeTask、钱包交付回调及原已绑定 setTable 继续复用。跨玩法附加详情保持 unknown，旧历史读取仅约束调用合同，原生回放采集的迁移见后续批次。

保留原确认回执条件、单批一百条/八兆预算及失败只记录日志后清除已尝试批次的规则；比赛逐手报告仍不生成。新回归覆盖写入期间新增报告、旧失败批次不重投且不删除新报告、热重建复用状态、重复结算去重、机器人不持久化、报告详情不含对手钱包金额以及原结算输入不变。RPC 注入、原注册表/host 兼容转换、报告附加详情及开发旧记录仍有明确边界，德州引擎和 SeatGame 仍待迁移。

原生回放随后接入 shared/native-history-types 与 core/game-history，strict 明确文件数达到 118 个。NativeHistoryPlayer/Action/Row/Snapshot、NativeCaptureHand/Table、NativeHistoryContext/Request/Records 进入实际快照生成、权限过滤、较早局号补查及各玩法返回结构；9 处热导入连接实际导出，删除 NativeReportCapture 手写接口。原用户中心直接调用实际采集类型，牛牛、炸金花、十三水、三公、麻将、二十一点及百人入口接入实际查询类型。

原动作私牌字段仍在复制时剔除，输入玩家继续沿原调用方已完成可见范围处理的合同；麻将须有原结算列表，二十一点须有原庄家结果才能生成快照。额外玩法字段和旧结算细节保持 unknown，不把身份过滤或数组存在当作完整内容校验。新增回归覆盖事件脱敏、输入对象不变、缺少结算原文时不补造、原底注/最新总局数保留及其他玩家记录排除。原回放热更新用例固定测试时钟，避免真实时钟跨越 30 秒查询窗口导致合并引用断言偶发失败；保留原引用相等及单次读取断言。

2026-12-02，旧快照读取及 HTTP 历史详情继续接入 shared/native-history-snapshot、game-history-detail-types 和 game-history-detail，strict 明确文件数达到 121 个。旧 JSON 解析返回 unknown，原结算玩家、动作、规则及详情仍在原提供方合同边界解释，不改变原解析和降级规则。2 处游戏服/大厅热导入连接实际导出，删除 NativeSnapshotExports 手写接口；详情账户、请求、源记录身份、序列化结果和成员展示均有实际类型。

Jinhua 仍在原记录副本上递归遮罩嵌套私牌别名，当前所有者保留其原牌，隐牌不携带牌型评价；其他已公开最终手牌继续沿原规则展示。牛牛牌型牌数组与手牌继续独立复制，并补充引用回归。已有 nativeHistory 快照仍返回原对象，旧 finalOnly 记录不伪造完整过程。新增回归覆盖嵌套数组遮罩、原日志不变、已保存快照引用、详情账户/币种/房号/局号隔离及非法查询不访问来源。德州引擎、SeatGame、远端记录实现及其他开发历史读取仍待迁移。

开发旧历史读取随后接入 cache/game-server/history-types、user-center 和 player-panel，strict 明确文件数达到 124 个。DevelopmentHistoryRow/Player/Table/Runtime 描述常驻旧结算结构，已保存报告与读取结果使用实际业务类型；LegacyReportExports 与 DevelopmentPanelExports 由实现类型测试对照。开发模块仍通过 dev 分支、生产侧接口按需加载，不引入正式类型检查对被剔除 cache 文件的静态依赖。

旧兼容查询可能省略币种，因此 LegacyUserCenterReport 明确 currency 可缺省；旧面板手数可能无结算日期，PanelStatisticsRecord/PanelServiceRecord 如实保留可缺省 endedAt。原日期比较仍排除无日期记录的近期统计，不补造时间，累计手数保持原行为。战绩读取只使用原行或已有保存报告的日期，不拿当前余额反推历史；旧德州动作中的私牌先剔除，展示层继续区分本人手牌与对手公开牌。新增回归覆盖保存时间优先级、缺省元数据、原源对象不变、账户过滤和原私牌展示。

德州引擎随后接入 holdem/types、engine、robot、critical、config、history-response 和 shared/holdem-room，strict 明确文件数达到 131 个。HoldemTable/Hand/Seat/Player、PlayingHoldemTable、回放动作、请求、结算和机器人决策/估算缓存用于实际实现；桌型不继承 RoomState 的任意扩展索引。6 处原动态引擎热导入连接实际导出，开发回放按 HoldemHistoryAdapter 调用并由类型测试对照实现，生产不静态依赖 cache。

入座与本手初始化字段明确区分，仍在原座位上写入本手状态，参与者/统计持有原对象；普通局、临界底注和必推局沿原发牌/烧牌布局、动作计时、边池和结算流程。新测试确认非法下注输入不修改筹码或事件，私人操作提示不广播，本手参与者与原座位引用一致，结算保持总筹码和原房间统计/创建时刻。机器人仍只按原允许的信息决策，估算缓存使用原手牌 WeakMap，不读取未来牌堆。

活动手牌到已初始化座位、有效张数到牌型评估等位置保留局部非空断言，不将类型替代运行时鉴权或资金校验；旧/非法手牌测试使用专用 fixtureHoldemHand，仅用于刻意不完整的夹具。SeatGame 及比赛状态仍保留旧动态边界，本轮不代表整个德州调用链无 any。

德州入口随后接入 holdem/entry-types 和 HoldemGame，strict 明确文件数达到 133 个。HoldemEntryTable/GameContext/TableContext、消息载荷、配置及比赛展示视图进入实际入口；比赛视图包含原盲注计划、原共享时钟、复活计数和最终结果 Map。5 处消息/引擎/规则/临界辅助及索引热导入连接实际导出，盲注辅助使用 HoldemBlindExports 约束调用并由类型测试对照现有导出。保留 SeatGame 基类的动态加载边界，不将其内部算作完成迁移。

消息金额仍以 unknown 传入引擎原校验；生产回放继续强制使用当前房间与认证会话身份，开发回放沿原本地适配。新增回归确认外部 roomId 无法覆盖当前桌、回放只发给请求者，比赛原休息时钟存在时不开新局，必推入场/站起依据桌上剩余筹码。具体桌型/机器人座位不继承旧任意扩展字段，防止兼容调用把 any 重新带入核心。基类、比赛控制实现和常驻热加载器仍待继续迁移。

座位基类的资金退出队列随后拆入 seat-admission-types/seat-admission，strict 明确文件数达到 135 个。SeatCashMember/Session、PartialSeatPayout、RoundSeatPayout、SeatAdmissionTable/Context/Game 用于实际结算后带出和部分带出；SeatGame 的两个方法按真实模块类型委派，原 watch/seated/minPeople 等虚方法仍通过当前游戏对象调用。基类其余方法仍未纳入 strict，两处旧上下文/虚方法转换是明确兼容边界，不能据此称 SeatGame 全部迁移完成。

原房间上的 partialCarryOut/roundAdmission、原玩家与会话、credited/persisted/removed 标记及原 Promise 均继续复用；入账确认后保存失败只重试剩余保存步骤，保留原资金操作身份和日志。SeatRuntimeTable 补充两类命名账本字段，仍保留其他旧游戏扩展。新辅助模块不拥有房间或进程状态，已加入可回收热模块；房间辅助由 9 个增至 10 个，完整已选模块由 244 个增至 245 个，相应回收/加载断言同步更新。

新增回归覆盖入账成功后保存失败的原账本进度、重试不重复入账，以及新旧辅助模块复用同一部分带出任务。基类其余入座/带入/离座方法、机器人流量实现和比赛编排仍待后续收紧。本轮不新增普通游戏故障恢复，不更改原资金确认规则。

`test/structure/typescript.test.ts` 验证错误配置在编译时被拒绝，验证带 interface、type-only import、declare 字段的热模块可更新，旧导出保持原行为；不支持的运行时 enum 会拒绝加载，保留旧处理器。

## 本地启动

```sh
npm run dev
# 或单独启动
npm run hall
npm run game-server
npm run match
npm run client-web
```

入口为 cache/dev.ts 和各服务 src/boot.ts。PM2 使用源码时仍是 `pm2 start ecosystem.config.cjs --env development`，其薄入口加载 .cts。源码切换后旧 JS 启动器不会自动变成 TS 启动器；现有运行环境需安排相应启动基础设施更新，不借本次迁移强行重启有活动牌局的服务。

## 热更新

watcher 监测 `.ts`，内容解析器识别 `.ts/.mts`。可回收工厂在解析 AST 前擦除类型；native load hook 将 module-typescript 转为普通 module 后执行既有延迟依赖绑定。旧图版本、常驻 registry/transport、连接、手牌、资金队列及 pending 任务仍由原对象持有。

类型导入没有运行时依赖，不因新增 interface 复制服务对象。辅助回归工具读取带类型源码时先擦除类型，再运行原隔离复制和回收测试；临时生成的纯 JavaScript 测试 fixture 不是业务源码。

## 生产构建和 Docker

`npm run build:prod` 先执行 tsc，再把服务端 `.ts` 编译为异步 CommonJS 工厂。自有 `.cts` 配置和运行时/部署工具去除类型后输出 `.cjs`，保持原生产路径：

```text
dist/production/ecosystem.config.cjs
dist/production/hall/src/boot.cjs
dist/production/game-server/src/boot.cjs
dist/production/match/src/boot.cjs
dist/production/client-web/src/boot.cjs
dist/production/shared/cjs-runtime.cjs
dist/production/shared/cjs-manifest.json
dist/production/docker/*.cjs
```

产物不含 .ts/.mts/.cts/.d.ts，不依赖 TypeScript 编译器；生产安装仍是 npm ci --omit=dev。static 原资源保持 .js。Dockerfile 从 builder 阶段复制编译后的部署工具，Compose 挂载和 pm2-runtime 的命令保持 .cjs，旧完整部署示例的线上配置步骤继续适用。

业务多文件更新发布匹配的 CJS、运行时和 manifest；首次从旧源码格式/加载器切换时安排维护。不要把 TypeScript 文件直接改名为 .cjs 后发布。

入座和首次带入随后继续迁移：sit/watch、carryPanel、onSitDown/onCarryIn/onCarryScore 及 expirePendingCarry 共 7 个方法移入原版本化 seat-admission 模块，新增 seat-funding-types，strict 明确文件数达到 136 个。已鉴权会话、座位、游戏钩子、面板响应、到期时间和过期玩家 Set 使用具体类型；请求的原金额和位置保持 unknown，经原流程转换校验。基类的委派仍保留旧上下文及虚方法兼容断言，不能算整个 SeatGame 已完成 strict。

原座位、cashWallet、带入凭证和 12 秒截止时间不复制；重复入座、重开面板及热更新不延长期限。过期座位先移除再转旁观，旧带入请求不自动重新入座；金额拒绝不取消期限，成功后仍沿原预留/扣款分支处理。新增热替换回归直接验证原座位/凭证及期限，既有钱包与牌局回归继续覆盖实际游戏调用。

离座流程继续接入 seat-departure-types：onStandUp、isUnsettledParticipant、canExitRoom、onCarryOut 和 onLeave 共 5 个方法移入原 seat-admission 热模块，strict 明确文件数达到 137 个。手牌的 statsPlayers/participants/players、嵌套成员身份、带出请求和当前游戏钩子使用具体类型；带出原值以 unknown 进入既有整数校验。afterSit、holdSeatUntilRoundEnd 和 abandonIfPlaying 的基类空钩子也补齐真实参数。

参与者、原座位和断线会话继续复用，需保留到手牌结束的玩家不会因类型迁移提前带出。部分带出仍由原账本和任务推进，入账成功但保存失败时不重复减少筹码或再次入账。站起保留原同步调用顺序，离开仍分别释放预留或返回旧筹码金额给原上层处理；未增加新退款队列，也未把原未等待的资金调用改称已确认异步结果。旧上下文/虚方法委派、机器人、消息分发、快照及比赛编排仍是剩余边界。

房间协议随后继续接入 seat-protocol-types：roomInfo、onLoginRoom、pushRoomSnapshot 和 onMessage 共 4 个方法移入原 seat-admission 热模块，strict 明确文件数达到 138 个。公开房间/座位 DTO、原会话与 socket 回调、比赛展示字段和各座位动作钩子使用具体类型，publicMember 的热依赖接入实际模块导出。玩法附加字段以 unknown 扩展，同时约束已命名的共享字段；消息原值保持 unknown，原 ctx.body 赋值只在既有协议边界解释，不充当完整 JSON 校验。

原广播与单连接快照顺序保持：先发送公开房间，再用原 table/session/socket 调用当前游戏的私有快照钩子，增量座位更新仍跳过重置客户端场景的房间广播。比赛现金座位操作在修改请求和调用资金钩子前拦截，排名请求也继续优先处理；带出分支直接返回原任务。新增回归覆盖公开字段、旁观去重、登录消息顺序、热替换后的逐连接快照及延迟站起标记。机器人调度、旧上下文/虚方法兼容断言及比赛编排仍未完成严格迁移。

定时推进继续接入 seat-tick-types：queueStart、tick、seated、nextSeat 和 shouldStandAfterRound 共 5 个方法移入原 seat-admission 热模块，strict 明确文件数达到 139 个。开始时间、比赛暂停/休息标记、带出屏障、机器人资料和开局/推进钩子使用具体类型。GameTask 根据三公、二十一点等实际开局结果补充同步 boolean，保留 void 与原 Promise 返回；未把异步任务包装成另一项任务。

共享 robot.ts 内部仍未 strict。定时入口按版本调用 SeatRoomRobotExports，根检查的合同测试对照实际导出，但不把这个调用接口算成机器人内部迁移。原资金续期、比赛分支、带出屏障、普通桌到期/暂停、机器人调用、座位坐标准备及游戏推进顺序保持；新的回归覆盖热替换引用、同步返回、原异步任务和暂停边界。创建/配置入口、旧上下文/虚方法和比赛编排仍需继续收紧。

创建和配置继续接入 seat-config-types：createTable、roomPolicy、maxPeople、minPeople、defaultBuyIn 和 buyIn 共 6 个方法移入原 seat-admission 热模块，GameBase 和 SeatGame 自身也纳入 strict，明确文件数达到 142 个。SeatGame 构造器改用具体 SeatGameSettings，共享设置、容量规则及创建后的字段有明确类型；原始 carry_min 与玩法附加字段保留 unknown，沿原 Number 转换和玩法解析处理。

创建仍先执行原 super.createTable，再初始化座位/时间等默认字段并应用当前玩法的 extraTableFields，继续使用原 cfg/config 和传入的成员引用。规则优先级、零值回退、带入额度的默认钩子及新房间等待真人的行为保持。SeatGame 中不再有 any 参数、显式 any 或推断为 any 的函数返回；但公开的 SeatRuntimeTable、RoomState/GameContext 仍保留旧 any 扩展，创建视图与旧返回/虚方法委派之间仍有受信断言，不能将“文件已 strict”称为整个基类调用链无 any。共享机器人循环、比赛编排和旧兼容边界仍需迁移。

共享机器人循环随后接入 robot-types，robot.ts 整体纳入 strict，明确文件数达到 144 个。座位和百人循环使用具体资料 Map、RobotSession 模拟余额、进出/冷却/带入/投注时钟、合法区域及下注请求类型。seat-admission 的热调用接入 robot 实际导出并删除 SeatRoomRobotExports 手写视图，座位时钟也复用 RobotSession；3 个测试文件对尚按动态基类继承的游戏入口保留明确兼容断言。

hundredWalletContext 按机器人标记区分原真人上下文与模拟钱包替换结果，不再把两种钱包混为同一泛型。原配置数值和内部响应在既有边界解释，局部非空断言保留原资料/期号初始化假设；未新增任意 JSON 校验或改变调度。去除类型后对比执行 AST，确认钱包调用、随机数、字段访问和进出/投注顺序保持；回归额外覆盖跨热替换完成原带入、模拟资金守恒，以及停用百人机器人仍等待原投注结算才离开。比赛编排、其他动态游戏入口和旧共享上下文仍需迁移。

德州入口随后将版本化基类热导入连接实际 SeatGame 导出类型，继承的资金/座位/定时方法不再来自动态兼容 any。创建结果和房间响应分别声明为 HoldemEntryTable、HoldemRoomInfo；两处 declare 只解释原工厂和虚拟附加投影边界，不生成运行时代码或覆盖基类方法引用。去除类型后，整个德州入口的执行 AST 与本轮修改前一致。历史首次记录前允许缺省，与实际初始化路径一致；旧生命周期标记补充明确类型。

原先精简 IO 的测试通过现有 fixtureGameContext 适配，生产方法继续要求完整上下文。新的编译回归拒绝创建后任意状态字段、字符串盲注及不完整继承钩子上下文；热替换回归保留原座位、带入凭证、原资金和统计对象。严格文件数仍为 144，因为本轮收紧的是已纳入文件间的继承关系，而非新增检查名单；其余六种座位游戏入口、旧共享上下文和比赛编排仍需迁移。

炸金花入口继续连接实际 SeatGame 导出，并以 ZjhTable 参数继承。GameBase/SeatGame 及 GameContext/TableContext 保留具体桌型；GameTableSeed 只表示基础工厂实际创建的元数据，SeatCreationState 表示共享初始化字段，创建结果与玩法桌型相交，未添加任意 any 索引。ZjhCreatedTable/ZjhRoomInfo 保留创建和公开响应类型，德州也改为携带 HoldemEntryTable 参数。配置 kind 限定为原字面量，消息结果反映实际 boolean/Promise<boolean>。

创建和房间信息继续直接继承原方法，declare 不生成覆盖实现；擦除类型后，两层基类、德州/炸金花入口及炸金花配置的执行 AST 均保持。共用两种玩法的旧测试显式表示实例和桌型配对，旧 registry/精简 IO 边界仅在测试适配；牌局动作测试从原参与者引用读取已初始化字段，未将普通座位强称为完整手牌参与者。新的回归覆盖比牌暂停期间热替换、原带入归属、资金和延迟站起；严格名单仍为 144 个文件，其余五种座位入口、旧共享边界和比赛编排仍需迁移。

牛牛入口随后连接实际 SeatGame<NiuniuTable>，配置 kind 保留原字面量，创建结果和房间响应分别为 NiuniuCreatedTable/NiuniuRoomInfo，消息返回值收紧为实际 boolean/Promise<boolean>。两处 declare 保留原工厂及附加投影的具体视图，不生成方法覆盖；擦除类型后，整个入口和配置的执行 AST 与本轮修改前相同。

原测试中只为结算提供强弱/倍率的残缺牌型放入独立测试夹具，生产评估仍要求完整 NiuHand；带出测试显式处理同步/异步结果，跨炸金花/牛牛的手牌使用字段守卫区分，原客户端 VM 的牌型回填使用可选具体字段。新增回归在真实抢庄和下注后热替换入口，验证原庄家责任、座位、手牌规则和带入凭证，再推进原局结算及延迟离座，确认模拟资金总额。严格名单仍为 144 个文件，其余四种座位入口、旧共享边界和比赛编排仍需迁移。

三公入口随后连接实际 SeatGame<SgayTable>，配置 kind 保留原字面量，继承创建方法声明具体 SgayCreatedTable。已有 roomInfo 覆盖继续计算客户端需要的开局筹码，SgayEntryRoomInfo 保留 sgya 参数和共享响应字段；原附加字段合并处使用一处具体视图断言，不生成新的投影调用，不写回实际筹码。擦除类型后，入口和配置的执行 AST 保持不变。

基类资金/座位钩子现在保留三公上下文，编译回归拒绝跨游戏调用及字符串下注参数；旧 seat-view 仍是独立迁移边界，测试仅在投影调用前显式适配。新增回归在真实下注后热替换入口，确认原手牌、规则、座位、下注和带入凭证，公开开局筹码不覆盖实际余额，再完成原局结算及延迟站起，验证模拟资金守恒。严格名单仍为 144 个文件，其余三种座位入口、旧共享边界和比赛编排仍需迁移。

十三水入口随后连接实际 SeatGame<SssTable>，配置 kind 保留原字面量，创建与公开房间响应分别为 SssCreatedTable/SssRoomInfo，消息结果收紧为实际 boolean/Promise<boolean>。两个 declare 保留共享工厂和虚拟附加字段的初始化视图，不生成方法覆盖；擦除类型后，入口和配置的执行 AST 与修改前一致。

理牌请求仍经原多重集合校验和数组复制，旧测试明确构造 front/middle/back 请求字段，未改业务校验。新增回归先提交一名玩家的方案，再热替换入口，保留原牌墩、评估结果、手牌规则、座位和带入凭证；完成其他玩家摆牌和结算后，仍等待原比较动画结束才离座，不重复入账。严格名单仍为 144 个文件，二十一点、麻将入口及旧共享边界和比赛编排仍需迁移。

二十一点入口随后连接实际 SeatGame<BlackjackTable>，创建结果声明 BlackjackCreatedTable，现有普通/赌场响应保留 BlackjackEntryRoomInfo，实际占座投影为 BlackjackPublicSeat。入座保留原 null/undefined 分支，afterRound 使用 Promise<void>/undefined 表示完成或未启动，playTick 按 GameTask 保留同步结果与异步任务。具体座位、工厂和附加投影仍有受信视图边界；未给通用状态增加 any 索引，擦除类型后入口/配置执行 AST 保持。

旧注册表/座位投影和精简 IO 测试在各自边界适配，生产接口保持约束。新增回归验证普通桌热替换保留原手牌及带入凭证直至结算清理；赌场模式共享原未完成资金保存任务，继续使用原账户绑定且不再次扣款。既有普通/赌场、真人上庄、分牌/加倍/保险及异步引擎清理回归继续执行。严格名单仍为 144 个文件，麻将入口、旧共享边界和比赛编排仍需迁移。

麻将入口随后接入 entry-types 并纳入 strict，明确文件数达到 146 个。MahjongGame 按实际 SeatGame<MahjongTable> 继承，三种玩法共用具体桌型/玩家/牌墙/动作消息，创建与公开响应为 MahjongCreatedTable/MahjongRoomInfo，动态命名的玩法参数保留数值规则；请求原值、未解释的旧历史和额外事件仍为 unknown。入口和配置擦除类型后的执行 AST 保持不变。

麻将引擎本轮仍通过明确 MahjongEntryEngine 合同热加载，根检查测试对照其旧导出；engine.ts、玩法 robot.ts 及开发历史内部仍未 strict，不能称整个麻将实现完成迁移。测试在原引擎/注册表/投影调用处通过 legacyMahjongTable 保留旧兼容边界，其他代码继续使用具体状态。新增极速麻将、长沙麻将、红中血流热替换回归保留原牌墙、玩家、时钟、规则和带入凭证，并经真实定时入口完成原局及延迟离座；测试同时遵循原资金续期和发牌补花等行为。七种座位入口均已连接实际基类，但其他动态热依赖、旧目录包装/共享边界和比赛编排仍需迁移。

麻将引擎随后接入 engine-types 并纳入 strict，明确文件数达到 148 个。活动手牌、物理牌墙/索引、成员与玩家、吃碰杠/胡和过牌响应队列、起手胡信息、事件、快照、资金索取及结算均进入实际实现；原始动作字段保持 unknown，沿原操作号/合法选项/牌值验证解释。入口按真实 engine 导出热加载，删除 MahjongEntryEngine 手写视图，两个玩法测试删除 82 处引擎调用的旧桌型适配。

去除类型后整个 engine 的执行 AST 保持；未更改发牌、响应排序、随机数、字段访问或资金调用。活动手牌、非空墙、合法庄家和来源玩家、已选操作、换牌完成及初始化后时钟仍有局部非空断言；创建手牌的初始对象经 satisfies 检查，随后补齐原 actor/时钟的视图仍是明确断言边界，不伪装为外部数据校验。新回归覆盖等待多方回复时热替换，保留原 offers/responses/回复/牌墙并确认胡优先于碰、重复回复与重复结算不重复动牌或资金。玩法机器人和开发历史仍通过明确合同调用，内部未纳入 strict；旧 registry/seat-view、其他共享边界和比赛编排仍需继续迁移。

麻将玩法机器人和开发回放随后纳入 strict，明确文件数达到 150 个。decisionContext 使用专门的可见字段视图，先过滤其他机器人再读取真人手牌；递归牌型估算使用 Map<string,number>，决策输入/选项/牌墩及历史记录/详情实际接入具体类型。引擎连接机器人实际导出并删除 MahjongRobotExports；开发历史保留生产侧接口及原 dev 分支加载，生产构建不静态依赖 cache。

原活动手牌、过滤后真人牌字段、已选吃牌/听牌选项形状仍保留局部非空和视图断言；机器人及开发回放擦除类型后的完整执行 AST 保持，未改决策、随机数、记录复制或查询顺序。新增热替换回归验证不读取其他机器人和未发牌墙、输入数组不变、已存快照不受现场修改影响、原时间/重复记录不续期，以及房间/查看者/八小时期限过滤。旧目录包装、共享上下文/注册表/座位投影、比赛编排和远端依赖链仍需迁移。

游戏目录 catalog-types/catalog 及七种座位入口 index 包装随后纳入 strict，明确文件数达到 159 个。六处原动态包装热导入接入实际游戏类导出，德州包装继续保留原类型；直接导入包装后仍能获得具体桌型。GameCatalog 的列表、数值键 Map 和游戏查找使用具体类型，CatalogEntry 按 normal/hundred/slots 区分，百人专用能力要求先按 kind 收窄，额外协议字段保持 unknown。

固定入口列表通过 CatalogModule 解释为内部通用合同，不是任意模块校验；合同仍使用旧 RoomState/配置，handler 自身的动态加载/调度未在本轮迁移，不能将目录接口称为各玩法内部已 strict。测试显式标记精简 IO、受信配置附加字段及可能同步完成的任务，生产类型未放宽。目录擦除类型后的执行 AST 保持，新增回归确认全部真实实例的元数据/家族能力及热替换后原默认实例、路由、房间和成员引用保持。其余百人/刮刮乐/街机包装及内部、旧调度/共享边界和比赛编排仍需迁移。

百人入口检查发现共享 HundredGame 仍是动态状态边界，随后优先将 HundredGame/hundred-types 纳入 strict，明确文件数达到 161 个。公共投注金额规范化、累计投注 Map、人数/会话/旁观集合、阶段配置/索引/时钟、原 Promise 及广播进入实际具体类型；消息、钱包、金额校验、GameBase 和机器人热导入连接真实模块导出。

公开旧 GameContext/RoomState 通过内部 HundredContext/HundredClockContext/HundredTable 视图接入，继续引用原上下文和房间，仍有受信断言；已有机器人调用上下文、工厂初始化及准备结果也保留明确边界，未称为任意输入校验。订阅分配及百人财务身份辅助尚未 strict，本轮以明确调用合同约束；原财务导出在测试按旧桌型边界对照。去除类型和同对象适配别名后，基类处理 AST 保持，请求验证、累计限制、扣款、任务和广播顺序不变。新增测试覆盖阶段任务跨热替换复用、完成后才广播，以及准备等待期间房间已移除则不再推进。CardShoeGame/BairenGame 及具体百人入口仍需逐个迁移，本轮没有把它们算作已完成。

牌靴共享入口 CardShoeGame/card-shoe-types 随后纳入 strict，明确文件数达到 163 个。入口按真实 HundredGame 导出继承，创建方法仅以 declare 保留原工厂引用，并为调用方返回具体的牌组、索引、玩法、状态和投注区；引擎赔率、消息原值、阶段任务及历史列表/详情使用具体类型。HundredGame 的可选钩子改用可擦除接口声明，消息返回合同覆盖具体玩法已有的异步处理，运行时不增加方法或任务包装。

引擎、历史、桌主、庄家和房间分配内部仍未 strict，以明确受信调用合同接入，并在测试对照百家乐/龙虎及原辅助导出；不能把合同存在称为整条调用链已迁移。原上下文仍通过同对象视图解释，已初始化后的倒计时保留非空断言。擦除类型并消除这些别名后，CardShoeGame 的完整执行 AST 保持；新增两种真实引擎的热替换回归确认仍等待原庄家任务，完成后只推进一次并广播，原牌靴、投注集合和已准备报价不被替换配置改写。BairenGame、具体百人类/包装、引擎内部以及订阅/庄家/财务辅助仍待继续迁移。

百人百家乐的 types/config/rules/odds/engine 随后纳入 strict，明确文件数达到 168 个。补牌和输赢判定、按牌值计数的递归概率、赔率缓存及明牌报价，实际接入数值数组、Map 和结果类型；引擎的原牌靴、已准备手牌、开奖结果、派彩金额/标记、路单及快照使用 BaccaratTable/Prepared/Result/Payment 等具体类型。消息、配置、补牌规则、定价和公共牌组热导入连接实际导出，配置用 satisfies 检查且保持原运行值。

公开引擎入口仍兼容旧 RoomState，并把同一对象解释为内部具体状态；原独立工厂先返回 BaccaratSeed，随后 migrateTable 补充玩法/会话/旁观集合，未凭类型增加初始化字段。工厂配置元数据、开牌时活动路单数组、已鉴权玩家、概率固定键及缓存淘汰处仍有局部断言；配置的额外动态键保持 unknown，不作为任意外部输入验证。桌主/庄家/历史和共享派彩内部仍经受信调用合同，在测试对照原导出；具体百人游戏类包装和龙虎等其他引擎仍待迁移。四个实现文件擦除类型、同对象别名及等价属性简写后，完整执行 AST 保持。新增真实引擎结算等待期间热替换回归，确认原派彩 Promise、手牌和冻结赔率继续复用，完成后只入账/保存一次，重复阶段调用不重复派彩。

龙虎 types/config/rules/odds/engine 随后纳入 strict，明确文件数达到 173 个。实际单副牌、准备的龙/虎与下一张索引、整数报价及客户端小数赔率、三种开奖结果、路单、主台/多台快照和派彩进度接入 DragonTigerTable/Prepared/Result/Payment 等具体类型。配置、规则、报价、消息及公共牌组热导入连接真实导出；卡牌与金额校验入口保留 unknown，继续执行原 Number.isInteger/isSafeInteger 等校验，不改变和局退半注、明牌区域及赔付算法。

公开引擎入口仍兼容旧 RoomState，通过同对象视图访问具体内部字段；原校验前后的数值解释及开牌时活动路单数组仍有局部断言。共享桌主/庄家/历史/派彩内部仍是受信调用合同，在测试对照原导出；DragonTigerGame 等具体类包装仍待继续迁移。四个实现文件擦除类型及同对象别名后执行 AST 保持。新增两条真实热替换回归覆盖奇数主注和局退半注及明牌冻结赔率：等待原保存任务时热替换，失败后保留已入账标记，重试只保存且不重复派彩；原牌靴、手牌、投注与开奖结果保持，多台快照继续移除仅供主台的 showdownPoints。

百家乐与龙虎的具体类、两种 index 及百家乐 history 包装随后纳入 strict，明确文件数达到 178 个。CardShoeGame/CardShoeEngine 增加桌型和配置类型参数，让两种已迁移的引擎与具体配置配对；入口按真实基类、引擎、配置及包装导出热加载，共享 createTable 返回具体桌型。declare 只描述原共享配置/快照投影，不添加覆盖方法或转发函数；从 index 导入也保留实际引擎、准备手牌及玩法专属房间参数。

百家乐 history 仍以受信调用合同加载未 strict 的共享历史，统一详情合同补充原投注与庄家展示字段，不冒充运行时校验。共享庄家测试刻意构造的残缺手牌、智能投注/报告安装的旧扩展，限定在测试侧 RoomState 和精简上下文边界，未向生产桌型添加 any 索引。共享调度的公开上下文仍沿用旧类型，不能称整条入口依赖链已无 any。六个相关运行模块擦除类型后的完整执行 AST 保持；新增两种 index 的真实热替换回归，确认创建/快照方法直接使用共享实现，原阶段任务、牌靴、投注、玩家会话、连接及结果引用保持，任务完成只入账/保存一次。BairenGame、其他百人入口与共享订阅/庄家/历史/派彩、旧调度和比赛编排仍待继续迁移。

共享 hundred-card-payout-types/hundred-card-payout/hundred-finance 随后纳入 strict，明确文件数达到 181 个。派彩实际使用泛型游戏/结果适配器，数值参与者/投注/账本 Map、原派彩任务、credited/persisted/notified 进度、庄家地区分账及报告字段均接入具体类型。财务辅助按原期号复用资金对象，投注键/金额/控制器选择进入实际类型；公共 HundredGame 改为连接真实 wagerFinance，百家乐和龙虎引擎连接真实派彩导出，删除两份手写派彩模块合同及旧财务模块合同。

共享庄家的 financeResults/settle 内部尚未 strict，本轮只通过明确能力合同调用并对照原导出。原预留入口已存在开奖结果/玩家集合、已鉴权身份、连接回退、初始化账本和启用财务后的提供方能力，仍保留局部非空或视图断言；不会把这些断言当成外部输入验证。派彩/财务以及两种引擎擦除类型和同对象别名后执行 AST 保持。新增热替换回归验证后续玩家拒付时前面玩家已完成的入账/保存/通知保持，离线待结算玩家继续领取并在完成后移出会话表，机器人使用原本地钱包；财务辅助回归确认原期号对象及 roundId、投注键、倍率和控制器选择保持，查询元数据不发起资金操作。庄家/历史/订阅内部、BairenGame 与其他百人入口、旧调度和比赛编排仍待迁移。

共享 hundred-banker-types/hundred-banker 随后纳入 strict，明确文件数达到 183 个。上庄请求原值、队列、待生效调整、共同抵押 Map、退款/保存任务、冻结责任及比例、完整分摊预检、地区结算和公开列表进入实际具体类型。牌靴入口、共享派彩及百家乐/龙虎引擎均改为热加载真实庄家导出，删除四份手写庄家模块合同；两种准备手牌、开奖结果及房间接入真实庄家状态，引用原队列和资金对象。

公开 RoomState/上下文仍通过同对象视图进入内部状态，原金额/区域检查后的值、财务启用后的提供方能力和抵押、已冻结责任/账本及拼接列表字段保留局部断言。列表仍用原空对象逐字段填充，不为类型改写执行顺序；五个相关运行模块擦除类型及同对象别名后执行 AST 保持。新增真实热替换回归保留原资金等待及队列/共同抵押引用，带入保存失败后重试不重复扣款；退款已入账后保存失败，重连只更新原庄家会话并继续保存，不重复退款或移除其他庄家。双区域责任分摊只执行一次。历史/订阅/桌主内部、其他百人入口/引擎、旧调度及比赛编排仍待继续迁移。

共享 hundred-table-owner-types/hundred-table-owner 及百家乐 table-owner 包装随后纳入 strict，明确文件数达到 186 个。桌主身份、延迟交接、当前/待生效设置、荷官/背景范围、原始请求、投注区域和阶段时钟进入实际具体类型。牌靴入口、百家乐引擎/包装及龙虎引擎均连接真实共享导出，删除三份手写桌主合同；两种配置/房间通过 CardShoe 接入共享桌主字段。

公开 RoomState/上下文仍以同对象视图进入，原数值和范围检查后的设置、已确认桌主、阶段时钟及无桌主时的 Map 查询保留局部断言，桌主名称继续 unknown；不新增运行时验证或改变缺省值。五个相关运行模块擦除类型及同对象别名后完整执行 AST 保持。两种包桌的真实热替换回归保留原桌主、当前/待生效设置、投注与手牌，咪牌结束去重不延长时钟，未结算投注保留延迟交接，结算后应用下一局设置且重复 beforeRound 不再次广播；非法及非本人设置批次不部分修改状态，也不提前触发洗牌。历史/订阅、BairenGame 与其他百人实现、旧调度和比赛编排仍待继续迁移。

共享 hundred-history-types/hundred-card-history 及开发 cache/game-server/hundred-history 随后纳入 strict，明确文件数达到 189 个。实际记录、数值可见玩家、个人投注/庄家详情、额外快照复制、去重、八小时过期和最多 100 条保留使用具体类型；百家乐包装/引擎及龙虎引擎/类连接真实共享历史导出，删除两份手写记录模块合同。

开发历史仍只经原 dev 分支加载，使用生产侧 DevelopmentHundredHistoryExports 合同并在测试对照真实导出；生产包及源码不静态依赖 cache。共享 RoomState/上下文、原已结算账本及倍率/赔率回退仍有局部视图和非空断言。生产查询继续连接原 native 历史模块，列表分支及旧日志的展示详情保留明确受信返回视图，不把断言称为远端字段运行时校验。六个相关运行模块擦除类型和同对象别名后 AST 保持。新增回归确认热替换保留原记录时间及已复制内容，修改现场结果或返回副本不影响保存记录，按玩家/房间隔离，重复记录不续期，八小时到期/100 条上限及原下注倍率/赔率回退保持；生产 record 不创建开发历史副本。共享订阅、BairenGame 与其他百人实现、旧调度和比赛编排仍待继续迁移。

百人 hundred-subscription-types/hundred-subscriptions 及直接依赖的 shared/game-server-routing-types/game-server-routing 随后纳入 strict，明确文件数达到 193 个。订阅条目、数值上下文 Set/Map、选中房间、原始请求、分配/注册表视图和游戏查找合同进入实际具体类型；HundredGame/CardShoeGame 连接真实房间分配导出，删除旧 HundredRoomsExports。共享路由的代理固定归属、Redis 目录/租约结果、节点及错误日志投影同步具体化，保留原归属和节点选择算法。

公开旧运行时/注册表仍以同对象视图接入，JSON 目录记录和异常对象仍是受信解释，不新增远端数据校验；已存在订阅/房间、非空节点、可选 Redis/资金和日志能力保留局部断言。通用游戏 lookup/旧房间 cfg 仍是内部合同；订阅 leave 回调原本不带 send，测试明确保留该旧边界，不称整个 handler 已 strict。四个相关运行模块去除类型和同对象别名后 AST 保持。新增热替换回归保留两个面板上下文及选中房间，退订不丢失待结算投注和玩家会话；同代理同玩法复用原活动桌，不同代理隔离，错误归属不创建新桌，真实 Redis 的代理归属/目录/租约回归通过。BairenGame、其他百人入口及引擎、旧调度和比赛编排仍待继续迁移。

BairenGame/bairen-entry-types 随后纳入 strict，明确文件数达到 195 个。入口按真实 HundredGame 继承，消息/订阅热导入连接真实导出，工厂创建保证、规则、人数/旁观/会话/投注集合、原始请求、动态房间列表及异步阶段任务实际使用具体类型；共享 createTable 仅 declare 保留原方法引用。HundredGame 快照合同将 myBets 标明可选，以覆盖 Bairen 原快照实际不返回该字段的行为，运行时响应不变。

引擎和规则提供方仍通过受信 BairenEntryEngine/RulesForRoom 合同调用，测试使用真实百人德州和百人 21 点导出；这些引擎及具体游戏类/配置尚未 strict，不能称整个百人实现完成。公开旧上下文、配置列表/注册表及生产历史入口仍保留同对象视图；tick 同步返回分支按原非 Promise 行为保留明确断言。擦除类型和同对象别名后入口完整执行 AST 保持。新增两种真实引擎热替换回归保留原结算 Promise、手牌、规则、投注、会话和已接受的倍率，等待期间不被新配置覆盖；玩家离开后会话保留至原结算完成，面板关闭保留选中主房间。具体 Bairen 游戏类/配置/引擎、旧调度、刮刮乐/街机和比赛编排仍待继续迁移。

bairen-engine-types/bairen-engine 共享引擎随后纳入 strict，明确文件数达到 197 个。实际投注批次和累计 Map、撤单原请求/操作/任务、手牌倍率/赔率、已完成玩家账本、财务预留/结算、路单进度、阶段与快照接入具体类型。钱包、金额校验、机器人、财务身份和账户限额热导入连接真实导出；开发历史继续只在原 dev 分支加载。BairenEntryEngine 删除手写接口，改由真实共享工厂返回类型派生，BairenGame 的调用处保留原上下文/IO 视图。

五种既有玩法 hand 适配器对照 BairenAdapter 合同，内部及具体 engine 包装尚未 strict，不称整条百人调用链完成。公开旧 RoomState/上下文、已初始化手牌/和局列表、提供方能力和动态异常仍有局部视图或非空断言；首次 createHand 不要求提前存在尚未归一化的 tieAreas。去除类型和同对象别名后共享引擎完整执行 AST 保持，原验证、金额计算、扣退/派彩和阶段顺序不变。新增热替换回归保留原待撤单及操作身份，退款响应失败后原请求在过期后继续完成；后续玩家派彩拒绝时，前面已完成玩家的账本保留，重试不重复派彩或更新路单。具体玩法 hand/配置/包装、旧调度、刮刮乐/街机和比赛编排仍待继续迁移。

百人德州 types/config/hand/engine/HundredHoldemGame/index 随后纳入 strict，明确文件数达到 203 个。五种可见模式、原始配置与数值房间规则、九张物理牌/Set、完整 PokerRank、四种赢家分支、旧路单格式迁移及统计实际使用具体类型。engine 包装连接真实共享工厂和 hand 导出，类按实际 BairenGame<具体桌型,配置> 继承，index 保留具体实例类型；共享 createTable 仅声明返回视图，不增加覆盖方法。BairenGame/RulesForRoom 增加桌型和配置参数，其余玩法继续使用原默认合同。

配置 JSON、受信旧默认值、标准物理牌评估结果及旧路单归一化后的数组保留局部视图或非空断言，不新增运行时验证。测试的跨游戏机器人夹具、精简上下文/IO 和已鉴权会话明确保留测试侧边界，生产具体桌型未增加 any 索引。五个运行模块擦除类型和同对象别名后完整执行 AST 保持。新增五种模式经真实 index 热替换的回归，确认原公开/遮蔽牌范围、手牌/排名/规则/投注及结算任务保持，完成后只派彩一次。其余 Bairen 玩法 hand/配置/包装、旧调度、刮刮乐/街机和比赛编排仍待继续迁移。

百人炸金花 types/config/hand/engine/HundredZjhGame/index 随后纳入 strict，明确文件数达到 209 个。五种红黑公开牌规则、物理六张牌、ZjhRank、红/黑赢家、候选牌缓存/排序、条件计数 Float64Array/Map、精确赔率和路单实际接入具体类型；原 235 克豹子、花色比较和枚举算法保持。包装连接真实共享工厂/hand/类导出，入口返回具体桌型，配置通过 satisfies 检查原运行值。

配置 JSON/受信默认值仍是明确视图，不新增运行时验证；测试的主台快照附加投影和精简结算上下文保留边界。共享定时 Host 的可选 session 使用最小钱包视图，实际玩家请求仍要求具体身份。五个运行模块擦除类型和同对象别名后完整执行 AST 保持。新增五种模式经真实 index 在后续玩家拒付时热替换的回归，保留原手牌/排名/冻结赔率/规则/投注、已完成玩家账本和原路单，重试只补未完成玩家且不重复更新路单。其余 Bairen 玩法 hand/配置/包装、旧调度、刮刮乐/街机和比赛编排仍待继续迁移。

百人牛牛 types/config/hand/engine/HundredNiuniuGame/index 随后纳入 strict，明确文件数达到 215 个。五种可见模式、四组物理牌/NiuHand、预留倍率/特殊倍数、公开牌样本定价、数值赔率及路单/统计实际接入具体类型；包装连接真实共享工厂/hand/类导出，入口返回具体桌型。原普通牛牛排名复用真实导出，保留百人自身的十倍责任与赔付规则。

Object.fromEntries 的固定四位置完整对象、配置 JSON/受信默认值及旧数组路单归一化仍保留局部视图；测试显式保留旧路单、主台附加投影、跨游戏机器人及精简结算边界，生产桌型没有 any 索引。五个运行模块擦除类型和同对象别名后完整执行 AST 保持，不改变采样或随机数顺序。新增五种模式十倍预留以及旧一倍预留手牌经真实 index 热替换、后续玩家拒付重试的回归，原手牌/排名/冻结赔率/倍率/特殊倍数/投注/账本及路单保持，只补未完成玩家，旧一倍责任不升级成十倍。其余百人21点/麻将及其他玩法内部、旧调度、刮刮乐/街机和比赛编排仍待继续迁移。

百人21点 types/config/hand/engine/HundredBlackjackGame/index 随后纳入 strict，明确文件数达到 221 个。六副牌靴/游标/切牌线、四位置物理牌、补牌动画步骤/点数/牌型、公开牌采样定价、阶段及洗牌、赔率和路单实际使用具体类型；包装连接真实共享工厂/hand/类导出，入口返回具体桌型。原普通/黑杰克/五龙/爆牌判定、对注限制和补牌顺序保持。

固定四位置 Object.fromEntries、配置 JSON/受信默认值、阶段保证已存在的手牌及拼接统计键保留局部视图/非空断言，不改变抽牌、报价和随机数顺序。测试移除原 fixture():any，旧附加快照及精简结算依赖保留明确测试侧边界，钱包修改直接使用已有 ctx.runtime。五个运行模块擦除类型和同对象别名后完整执行 AST 保持。新增真实 index 热替换回归，保留原牌靴/切牌线/游标、补牌步骤/冻结报价和已付玩家账本，重试只补未付玩家、下一局继续原牌靴；切牌洗牌等待期间替换入口不重洗、不重置截止时间。百人麻将及其他业务内部、旧调度、刮刮乐/街机和比赛编排仍待继续迁移。

百人麻将 types/config/hand/engine/HundredMahjongGame/index 随后纳入 strict，明确文件数达到 227 个。四十张物理牌、两侧手牌/牌型、0/1玩法别名归一、公开牌条件计数与报价、和局/边注及路单实际接入具体类型；包装连接真实共享工厂/hand/类导出，入口返回具体桌型。原牌型排序、每种牌四张、公开首牌条件下的 38*37 权重以及和局主注退款规则保持。

配置 JSON/受信默认值及公开旧 RoomState 仍保留局部视图，不新增运行时校验。测试的小型牌型/公开牌定价夹具和精简结算依赖明确适配，删除旧定价夹具的 any 扩展；完整业务手牌有明确创建时间和结算字段。五个运行模块擦除类型及同对象别名后完整执行 AST 保持。两种玩法别名经真实 index 在后续玩家拒付时热替换的回归确认，原公开牌/手牌/冻结赔率/规则/投注、已付账本和路单保持，重试只补未付玩家；既有所有公开首牌组合枚举、和局/边注、普通麻将主机及独立百人连接隔离回归通过。其他百人/街机、旧调度、刮刮乐及比赛编排仍待继续迁移。

TurntableGame/turntable-types/turntable-rules/turntable-engine 及奔驰宝马、森林舞会、飞禽走兽、麻将转了、趣味捕鱼的 config/index 随后纳入 strict，明确文件数达到 241 个。原30区域与互补投注、轨道/结果/冻结赔率、金额与轨道验证、路单/连胜计数和跨局规则更新实际接入具体类型；五种配置和入口连接真实共享导出，创建返回具体转盘桌型，继续复用共享工厂及资金处理。

配置 JSON、动态玩法 Params/赔率对象、共享初始化后的具体规则及公开旧上下文/房间仍保留局部视图，不新增运行时守卫。两个原表达式箭头为同对象视图使用块体，擦除类型并消除别名/等价块体后，全部13个相关运行模块执行 AST 保持，未改赔率精度、轨道取样、原随机数顺序或资金调用。新增五种玩法经真实 index 在后续玩家拒付时热替换的回归，保留原结果/轨道/报价/投注、已付玩家账本及路单，重试只补未付玩家；下一局采用新轨道与赔率，当前局保持已接受政策。既有撤单责任/退款重试和每种互补区域组合回归通过。handler、刮刮乐、其他共享边界及比赛编排仍待继续迁移。

SlotsGame/slots-types、ggl-core 的 entry-types/GglGame/rules/reel-profile 及麻将胡了/赏金女王两种 config/reel-config/类/index 随后纳入 strict，明确文件数达到 255 个。入口继承和热导入连接实际已迁移模块，具体房间/消息路由、只读卷轴/面额/中奖倍数配置和原20符号中奖判定实际接入类型。两种配置使用 satisfies 检查原值，创建方法保留原实现，不新增覆盖构造或资金调用。

ScratchEntryEngine 仍是对未 strict 票据引擎的受信调用合同，在根检查对照真实导出；响应附加字段保持 unknown，库存/RPC/资金/历史内部尚未迁移，不能称整个刮刮乐已完成。SlotsSettings 沿用旧 GameDefinition 扩展，公开旧上下文/工厂和异常消息仍保留明确视图。故意可变配置、精简IO/报告扩展只在测试适配。12个原运行模块擦除类型和同对象别名后完整执行 AST 保持。两种真实 index 热替换回归确认已接受兑奖和原队列保留，离开等待原派彩完成，重复指定票据不重复扣款/派彩或历史；原权威票据及 ES 历史查询回归通过。票据引擎/服务内部、其他共享边界、handler 和比赛编排仍待继续迁移。

刮刮乐 history-types/history 随后纳入 strict，明确文件数达到 257 个。可信账户、规范化查询/时间窗、原 ES 行和 log 原值、验证后的中奖记录、缓存结果与并发 pending Map 实际接入具体类型；prizeFromMask 及旧票据 engine 的 history 热导入连接真实导出。

旧 GameRuntime/RoomState 经同对象视图接入，JSON log/缓存记录保留明确解释边界；面额整数/符号验证后的数值和数组仍有局部断言。缓存继续只执行原 gameRoomId/数组检查，不称缓存行已重新验证；没有更改权限检查、统一 ES 来源、31 天查询窗或 180 秒不续期规则。擦除类型及同对象别名后 history 完整执行 AST 保持。新增两种游戏真实模块在 ES 等待期间热替换的回归，仍共享原 pending 任务，返回授权且去重的结果；缓存命中不续期，到期重新读取 ES、账户键隔离，失败等待任务清理后允许后续请求重试。票据引擎/库存/RPC 等内部、handler、其他共享边界和比赛编排仍待继续迁移。

刮刮乐 engine-types/engine 随后纳入 strict，明确文件数达到 259 个。购买/兑奖/多台原始请求、票据服务方法、响应码及额外字段、关闭窗口/额度/数量检查和原报告字段实际接入具体类型；规则、金额及历史热导入连接真实导出，GglGame 改为实际引擎导出并删除 ScratchEntryEngine 手写接口。客户端和服务附加值仍是 unknown，沿原检查解释。

运行时注入票据服务及开发工厂仍通过受信调用合同接入，未宣称库存/RPC/资金防重内部已 strict。公开旧上下文/房间、原整数检查后的金额/报告字段和未知异常保留局部视图；不新增验证，不替换原服务或库存队列。引擎擦除类型及同对象别名后完整执行 AST 保持。新增两种真实引擎在奖金已入账但保存失败时热替换的回归，保留原待处理票据及队列，重试不重复扣款/派彩；原确认报告标记阻止额外报告，旧提供方保留回退；非法购买/关闭窗口在调用服务前拒绝。库存/RPC/控制计划等内部、handler、其他共享边界和比赛编排仍待继续迁移。

卷轴采样 core/slots-reels 与刮刮乐 ggl-core/control-plan 随后纳入 strict。循环卷轴/只读符号、WeakMap 缓存、精确 bigint 权重/后缀计数、随机源/条件谓词，以及三种候选票据/模式、资金决策请求和金额字符串实际进入实现。擦除类型后两个运行模块的执行 AST 与迁移前一致，未改变概率、版本哈希、候选生成或决策确认顺序。

Array.isArray 会将已声明的只读数组重新收窄为 any[]，因此 strip.slice 在原符号校验后恢复 number[] 视图；Map.get 的局部非空断言依赖原计数初始化及加权选择，不新增运行时守卫。远端响应字段保持 unknown，decisionId 仍只有原真值检查，不能称其已验证为字符串；finance 接口是受信调用合同，不代表远端实现或票据 RPC 内部已严格检查。回归覆盖条件样本精确权重、非法熵、冻结配置弱缓存和可变配置/返回计数隔离；两种刮刮乐的真实选奖模块在资金决策等待期间热替换，原请求、候选符号/停止位置/版本、期号和选中对象保持，各自决策只返回计划。库存/RPC、handler、其他共享边界和比赛编排仍待继续迁移。

刮刮乐 rpc-ticket-types/rpc-tickets 随后纳入 strict，create-handler 的票据热导入连接实际工厂。原始请求 unknown、冻结字段/序列号数组快照、账户作用域、候选票据、资金调用、常驻任务 Map/准入计数及钱包刷新实际使用具体类型。规则 kindOf 只需 roomType 投影，不再要求完整旧房间。两个运行模块及 handler 擦除类型、同对象别名、等价箭头块体和属性简写后，执行 AST 与迁移前保持；原确认/重试顺序、每账户8项/全局256项限制、请求和配置快照不变。

原 RPC 门面、公开旧上下文/房间/钱包及 ES 历史桥接保留受信视图。code 和分配序列数组仍沿原提供方合同，其余未验证响应字段为 unknown；原数字/公开票据验证后保留局部断言，不把提供方合同称为新增运行时验证。旧常驻 owner 可能缺少准入计数，仍按原字段原位初始化后使用，未移动任务或修改所有权。history-only 测试精简上下文明示适配，生产不使用测试构造。新增两种游戏在兑奖已由模拟权威确认、响应丢失时真实模块热替换的回归，复用原任务/计数 Map，先查状态再以原请求确认，模拟权威只记一次兑奖；钱包加载中身份变化拒绝结果并释放原账户计数，后续新身份请求继续。开发库存、共享 RPC 门面/传输、handler 内部、其他共享边界和比赛编排仍待继续迁移。

开发库存 cache/game-server/scratch-ticket-types/scratch-tickets 随后纳入 strict。账户、待刮/已兑奖票据、报价与售出记录、逐房间历史、累计奖金、原任务 Map 和开发随机源实际使用具体类型，规则热导入连接真实导出，返回服务对照 ScratchTicketService。原 resident 注入经同对象视图接入，Map 已初始化取值/有界淘汰、可选清理时间和原 credit 能力保留局部非空断言；数组/字符串沿原验证后解释，并处理 Array.isArray 对只读数组引入的 any[] 推断。fail 明确为 never 函数后，原面额/票据守卫可直接收窄后续字段。开发请求保持原引用，不额外引入 RPC 层的冻结快照。

库存模块擦除类型、同对象别名和等价解构属性简写后，执行 AST 与迁移前保持；未调整账户/报价/售出清理期限、售出占用、扣款或已入账/完成标记顺序。新增两种游戏真实库存模块替换回归：整本票据已扣款但保存失败时，账户/市场/任务 Map 和原20张票据保留，下一版本兑奖使用原符号/开奖结果、不重新开奖或重复扣款/派彩；拒绝扣款释放市场占用，旧报价可供下一版本重试，历史返回副本不会修改已存状态。开发库存继续完整剔除生产，生产动态开发工厂沿原合同并由测试对照，不新增生产侧对 cache 的类型导入。共享 RPC 门面/传输、handler 内部、其他共享边界和比赛编排仍待迁移。

资金传输 shared/rpc/types/lottery-transport-types 与 utils/lotteryGrpc 随后纳入 strict：九种方法名、动态 Unary 客户端/回调、真实 gRPC Metadata 与截止时间、整数业务码、地址/超时键和连接 Promise Map 实际接入具体类型。传输层不解释请求及其余经济字段，保留 unknown，由原资金门面/游戏入口按既有职责处理。动态客户端、固定方法表填充、原业务码验证后的响应及 Map 初始化后读取保留局部视图/非空断言；路由配置沿原 address 或 agents/nodes 解释，不新增配置或经济字段校验。

擦除类型和同对象别名后传输模块执行 AST 与迁移前保持；原代理固定写节点、客户端和连接缓存的常驻归属、超时分类、同错误对象补充 status/uncertain 及无额外请求重试的行为不变。新增九个方法的原 this/Metadata/截止时间/请求与响应对象身份回归，以及错误对象身份/分类/不确定性和无效响应码回归。真实 gRPC 用例在原余额查询挂起期间替换资金门面，两代理按配置指向同一节点并复用原传输，旧请求只发送一次并在响应后完成，原关闭入口后后续调用创建新连接。CommonRpcProd 门面和其他 RPC 传输/适配器内部仍未因此 strict，handler、其他共享边界和比赛编排仍待迁移。

存储传输/生产资金门面 shared/rpc/types/storage-transport-types/common-prod-types、utils/gogameStorageGrpc 和 implementations/prod/commonRpcProd 随后纳入 strict。存储 Unary/流式客户端、真实 Metadata/截止时间、比赛事务阶段/回调结果泛型、连接缓存与打开 Promise，以及现金钱包/牌局资金/奖池决策/权威票据的实际调用合同进入实现；CommonRpcProd 由类型测试对照真实 CashCommon/FinanceRpc/ScratchRpcGateway/CommonRpcService，不新增覆盖方法或运行时桥接。

JSON/未解释字段保持 unknown。call<T>、现金/牌局资金与票据返回视图是原提供方合同，不能当成新增运行时经济校验；事务快照仅沿原 row.id、registrations 真值及 outbox 数组检查解释，未解码成完整比赛状态。动态客户端、缺失响应的原捕获分支、先建连接尝试对象再补 Promise、事务阶段保证的回调结果保留局部视图/非空断言。GatewayRpcProd 仅给原玩家统计回执补 unknown 字段视图，其内部仍待迁移；交易/occurrence 测试的部分能力夹具明确在测试边界适配，生产不补假方法。三个运行模块擦除类型和同对象别名后执行 AST 保持，原资金请求、禁止直接覆盖权威余额、事务提交确认及连接常驻归属不变。

新增回归覆盖存储 Unary 的 Metadata/截止时间/未知 JSON、损坏或缺失响应及错误对象身份；流式事务在原回调完成后写提交，并等待 committed/结束后返回同一结果，比赛缺失跳过工作，无效快照、回调失败或缺失提交确认取消一次；票据门面保留权威错误、无效 JSON 的 uncertain 标记和解码形状校验，未验证的中奖金额仍交原游戏验证。真实 gRPC 提交/回滚/丢失确认、资金金额字符串、旧/新门面复用常驻连接及热工厂回收回归继续覆盖。Gateway/Lobby/Bus、通用 data-center 传输、RPC 适配器/存储仓库内部、handler、其他共享边界和比赛编排仍待迁移。

通用 data-center 传输与鉴权/报告网关的 shared/rpc/types/data-center-transport-types/gateway-prod-types、utils/dataCenterGrpc 和 implementations/prod/gatewayRpcProd 随后纳入 strict。十三方法名/Unary 回调、截止时间、常驻连接缓存与打开 Promise、鉴权/登录投影、历史规范化查询、报告/回执和原一次性发送任务实际进入具体类型；网关保留实际 GatewayRpcService 实现，并由类型测试对照刮刮乐历史接口。

传输沿原逻辑仅检查响应真值，方法泛型不替代业务码或对象结构验证，GetSesson/getSesson 的既有拼写保持。登录显示字符串/图标/币种依赖原 protobuf/提供方合同，原身份/业务码检查继续执行；未解释的远端身份值、记录详情和回执字段保留 unknown，不据此称任意 JSON 已完整校验。动态客户端、固定方法表填充、先建连接尝试对象后补 Promise 和原回执解释保留局部视图。擦除类型和同对象别名后两个运行模块的执行 AST 保持，未改配置变更时的连接取消、历史分页限制、报告发送顺序或任何资金调用。

新增十三方法绑定/截止时间/原请求响应对象、错误身份与分类回归；真实 gRPC 验证身份不符拒绝、登录钱包固定零值、token 特定业务码处理、原分页/日期参数转换和 int64 总数不丢精度。真实旧/新网关在登录资料查询挂起期间复用原常驻传输，原请求只发送一次并完成；ES 回执失败时原三类报告各只尝试一次，继续其余批次、不重投，回放移除 replayOnly 并保留其他原字段。Lobby/Bus、RPC 适配器/存储仓库内部、handler、其他共享边界和比赛编排仍待迁移。

Lobby/存储仓库的 shared/rpc/types/data-center-store-types、implementations/prod/dataCenterStore 和 lobbyRpcProd 随后纳入 strict。仓库30项有限操作/结果映射、原 Number 参数转换、配置行/补丁、提供方返回合同和 withMatch 泛型回调结果实际进入实现；Lobby 的 store 连接真实工厂导出，按实际 LobbyRpcService 检查，不新增方法覆盖或服务调用。

原动态方法表先以有限键/unknown 填充后解释为完整仓库，实际列举的操作由穷举回归对照，不把这种断言称为运行时验证。房间配置仍沿旧 RoomConfig 扩展，其他行采用 WireObject 提供方合同，未解析的比赛文档字段继续保留 unknown；call 返回合同不意味着远端字段或比赛状态已完成校验。两个运行模块擦除类型后执行 AST 与迁移前一致，未变更请求名、Number 转换/保存排期的零值回退、事务确认或连接归属。

新增回归遍历全部30仓库操作和25个Lobby入口，确认原RPC名、参数转换及输入/返回对象身份；真实仓库/Lobby模块替换期间挂起的事务仍持有原文档并返回原对象，事务回调只执行一次，旧/新Lobby继续调用各自原仓库。既有真实gRPC配置读取、比赛管理、原子排期生成、回调提交/回滚、丢失确认及热工厂回收回归继续覆盖。Bus、RPC适配器、开发仓库、handler、其他共享边界和比赛编排仍待迁移。

Bus/Redis 租约与会话的 shared/rpc/types/bus-prod-types/session-store-types、implementations/prod/prodDeps/busRpcProd、cash-carry-store/game-session-store 随后纳入 strict。真实 Redis 的 EX 缓存和 PX-NX 锁调用、订阅回调/Map、缓存结果、带入租约请求/结果、内存会话主连接/配对/序列/任务尾、AsyncLocalStorage 账号锁及泛型操作结果实际进入实现；Bus 的两个存储成员连接真实工厂，依赖注入通过实际 ioredis 类型检查，并 implements 既有 BusRpcService。

四个运行模块擦除类型后执行 AST 保持，Lua 脚本原文、订阅/续锁/清理顺序及常驻归属不变。Redis JSON 沿原脚本/提供方合同解释，局部整数检查后的金额、原租约 TTL、可选能力在闭包中的调用及已建立的记录保留局部视图/非空断言，不新增解析验证。会话校验按原实际结果保留内存布尔与 Redis 数值标记；生产要求 Redis 时继续拒绝缺失存储，普通缓存仍保留原缺省返回。现金租约键仍按代理/玩家/币种区分，会话身份仍沿原代理/玩家账号锁处理，不更改现有范围。

新增真实 Redis 回归覆盖订阅顺序/渠道隔离、缓存命中和租约读取不续期、带入金额修订与令牌保护；两个 Bus 实例中替换登录等待原已接受操作完成后生效，旧连接失效且账号操作锁释放。内存两个存储共享原记录与任务尾，嵌套账号锁可重入，回调失败仍释放排队工作。无 Redis 的生产租约/会话操作继续拒绝，既有热替换连接/控制器回收、跨实例会话和真实 Redis 路由回归继续覆盖。RPC 适配器、开发仓库/Bus、handler、其他共享边界和比赛编排仍待迁移。

RPC 适配器/统一入口与开发 Bus 的 shared/rpc/types/rpc-adapter-types、adapters/rpcAdapter、index 及 cache/rpc/busRpcDev 随后纳入 strict。四类服务的公共能力/可选生产能力、按服务名返回的具体类型、开发模块构造合同、生产热模块真实导出、原型方法绑定、导出实例生命周期及开发缓存/会话成员实际进入类型。开发模块继续原 require 按需加载，由测试对照真实导出，生产类型不静态导入 cache；开发 Lobby/内存仓库内部仍含 any，不能称整个开发链已严格检查。

公开旧 runtime.rpc、已由原型枚举确定的方法字典保留受信视图，原绑定继续指向新业务对象，服务对象/附加字段不替换。Game-server 生产启动把真实 Redis 依赖接到原目录租约的旧 RedisCommands 接口时保留局部视图，不因此称该旧接口所有扩展已迁移；ServiceConfig 仍沿原动态扩展。CommonRpcProd 的 agent 参数只在类型上允许省略，兼容开发单参数余额调用，不改运行时路由。适配器/index/开发Bus、该参数及启动桥接擦除类型后的执行 AST 均保持；非法支付动作测试明确标记预期类型错误，保留原运行时拒绝断言。

新增开发/生产选择四类原服务对象、具体名称及非法名称拒绝回归；开发 Bus 缓存命中不续期、过期删除且 Map/事件对象保持，两实例共享原会话归属。真实 Redis 中执行实际热替换适配器，原 common/gateway/lobby/bus 对象、订阅/会话/带入对象及附加 owner 保持，挂起资金请求只发送一次并完成，刷新后的原订阅仍接收消息。真实 initRpc/closeRpc 回归确认导出实例与 Redis 依赖同步建立/清理。开发仓库/Lobby、handler、其他共享边界和比赛编排仍待继续迁移。

开发配置/库存仓库的 cache/rpc/store-types、seed、store 和 lobbyRpcDev 随后纳入 strict。房间种子/只读元组、JSON 载荷、比赛/门票/汇率/奖励/盲注配置行与 Map、已发放请求及持有记录实际进入类型；开发 Lobby 的 store 连接真实工厂，并 implements 原 LobbyRpcService。开发更新不存在的行原本返回 null，共享仓库结果合同同步补充该分支，不改运行行为。

原管理入口负责输入验证，开发仓库仍按原引用/字段解释，局部行/发放请求视图不新增验证。JSON clone 沿原配置对象合同解释，不作为任意泛型对象的运行时校验；缺省排序值和已确定玩法的种子索引保留局部断言。三个运行模块擦除类型和同对象别名后执行 AST 保持，目录数据、默认值、排序、JSON 比较防重及原按配置ID覆盖重复种子行的行为不变；本轮不修改该原内存目录特性。

新增回归覆盖 JSON 查询副本隔离、更新ID/同排序项顺序/缺失返回；并发重试同一门票请求只扣一次库存，冲突与属性顺序不同的请求沿原 JSON 比较拒绝，调用方后续修改不会改已保存请求，停用后原成功请求仍可重放，失败发放不占请求ID、补库存后可重试。草稿与被引用盲注删除保护、汇率更新保留原ID和附加字段均验证；真实开发 Lobby/种子模块替换后显式沿用原仓库仍保留已售票据和查询结果，不称新增自动状态迁移。开发比赛事务仓库、房间配置监听、handler、其他共享边界和比赛编排仍待迁移。

开发比赛事务仓库/配置监听与共享仓库选择的 shared/rpc/types/tournament-store-types、tournaments、cache/match/store-types/store 和 cache/rpc/room-config-types/room-configs 随后纳入 strict。仓库选择及开发工厂合同、原任务队列/排期/时段映射/文档 Map、泛型事务回调结果、动态种子模块真实导出与 FSWatcher 状态实际接入类型；开发工厂由类型测试对照真实导出，生产不静态导入 cache。

旧 runtime/store/roomStore 注入经同对象视图解释；排期附加字段和完整比赛状态仍是 unknown，不代表比赛业务编排已完成迁移。原已存在排期取值和原 ID/时段键沿既有检查后解释，未添加验证或更改转换。三个运行模块擦除类型、同对象别名和等价属性简写后执行 AST 保持，原队列清理、事务先保存行再保存文档、回调结果复制、排期去重和监听注册顺序不变。

新增真实开发仓库热替换回归保留原队列/排期/时段/文档 Map，原挂起事务完成后排队事务继续读取其已保存状态，回调各执行一次；失败回调不保存改动且释放队列，缺失比赛跳过工作，查询/返回副本与存储隔离。并发排期只创建一场，原代理归属、陈旧快照、停用和排期副本隔离保持。配置监听回归使用 fixture 自有源码的真实版本化导入及受控 fs.watch 回调，验证重复刷新只注册一个监听器、仅更新种子投影并保留原仓库/钱包、回调失败记录原错误对象；不称已验证操作系统文件事件时序。handler、比赛业务状态/编排和其他共享边界仍待迁移。

比赛生产支付适配/回执验证和防重的 shared/tournament-payment-types/tournament-payment、tournament-dedup-types/tournament-idempotency/tournament-dedup-timer 与 match/src/payments 随后纳入 strict，编排中的两处热导入连接实际支付/验证导出。支付计划、原始回执字段、权威调用、异常状态、精确 bigint 票据汇率分数、响应/在途 Promise Map、当前 sweep/原计时器和泛型 run 实际进入类型。

支付适配器保持未知结果，由原比赛业务验证；5xx 后仅查询一次状态，查到原终态时返回其原结果，不重新发送资金操作。旧 runtime/RPC 注入、异常 status、原守卫后的金额和同键缓存值保留局部视图，防重泛型输出依赖原请求键/工作结果合同，不新增结果校验。模式投影保留附加字段，并在类型上允许原 ticketCredit/ticketOnly 被删除；完整比赛状态、开发支付及游戏服钱包模拟仍未完成迁移。五个相关运行模块擦除类型和同对象别名后执行 AST 与迁移前保持，未改变付款/退款/派奖、票据抵扣、防重清理或计时器所有权。

新增三类支付在丢失原响应时跨真实模块替换回归，仅查询原计划、原资金请求只发送一次；业务拒绝不查询、查询失败或未确认仍重抛原错误。真实防重替换保留原 timer/entries/pending/在途任务，多调用得到独立副本；完成后固定一小时，命中不续期，过期只清理响应且保留原资金 owner。模式投影不修改原计划或复制其额外对象，回执拒绝未校验字符串金额、变更币种/身份/票据，原精确汇率分数保持。开发支付/游戏服钱包模拟、控制协议、比赛业务状态/编排、handler和其他共享边界仍待迁移。

比赛控制 helper 与开发支付/游戏钱包模拟的 shared/tournament-control-types/tournament-control、cache/match/payment-types/payments/wallet/control 随后纳入 strict。签名信封/未知原文、请求泛型结果、开发计划/回执/退款标记、原资金 journal 和按账户 Promise 队列、钱包结果与会话推送实际进入类型。控制 helper 的泛型是原调用方/提供方合同，不验证完整 payload 或远端 data；原 HMAC、30 秒有效窗、nonce 字符串和业务响应码检查继续执行，5 秒请求超时及错误原因传递不变。

旧 runtime/RPC/IO 注入、原数字检查后的字段、按请求键解释的 journal 角色、固定三方法表与 JSON 原文保留局部视图，不新增守卫或完整对象验证。开发游戏钱包仍使用原同步扣款/派彩结果，未升级成异步钱包语义；保存前记录进度、原退款标记、原账号排队/清理和余额推送范围不改。三个运行模块擦除类型和同对象别名后执行 AST 保持，开发实现继续剔除生产。原空会话测试把未使用的 IO fixture 明确为 send 能力，生产调用不引入测试构造。

新增控制签名精确30秒边界、原文篡改/nonce拒绝和未知payload合同回归；真实WebSocket请求使用原签名，原远端错误/原因传递和坏JSON拒绝，不重发请求。开发支付真实模块替换期间保留原在途任务/timer/journal，响应缓存过期仍不重复扣退款；游戏钱包扣款后保存失败时替换保留原journal/账户队列，重试沿原记录不重复扣款，退款和奖励重放只入账一次，推送只发同代理原会话。主控制器/跨实例表协调的动态协议视图、比赛业务状态/编排、handler及其他共享边界仍待迁移。

client-web 的 HTTP/worker 入口批次补齐 service-types、app/boot、scratch-multi-response 以及 hall/hot 的泛型监听合同。配置端口/原始 worker 数量、HTTP 请求/响应、应用模块、脚本缓存、IPC 未知消息、定时器、热回调及语言文件投影实际进入类型。service-types、scratch-multi-response 和 shared/hot-watch-types 明确纳入 strict；app/boot/hall-hot 的本文件严格诊断无错误，但它们静态依赖的 shared 热加载器内部仍有动态类型，整条入口加载链尚未纳入 strict，继续参加根兼容检查。

dev 补丁与四种尚未迁移的脚本适配器使用原字符串调用合同，不把合同称为内部已严格检查；共享监听器的泛型模块是原入口导出受信边界。原 primary 的 worker 字典、已建立 worker/定时器以及 IPC 同对象解释保留局部断言，不新增消息守卫。四个运行模块擦除类型和 IPC 同对象别名后执行 AST 与迁移前一致，原重试次数/间隔、停机清理、资源路径、缓存时机和监听/加载排队顺序保持。

client-web 现有100项测试通过，覆盖两个真实 worker 共用端口、崩溃后补进程/统一退出及单进程/非法数量拒绝。新增真实应用模块替换回归在同一 HTTP listener 上切换新应用，保留的旧应用仍可服务，版本/无版本脚本路径结果一致，CORS 和 no-store 保持，原 static 文件内容保持；原热加载失败保留旧应用的回归继续通过。剩余浏览器响应适配器、shared 热加载器内部、比赛主控制器/编排及消息处理仍待迁移。

client-web 的 browser-response-types、hundred-cleanup-response、holdem-replay-response 和 room-ui-response 随后纳入 strict。原生 WebSocket/房间连接、主连接登录等待、百人退订任务与通知归属、比赛换桌配置/事件/UI 回调及德州回放字符串适配使用实际类型；app 的三处热导入改为连接实际模块导出。room-ui 对非字符串输入继续返回原对象，泛型重载保留该调用行为。

原 Cocos 注入对象只按被调用的能力解释，协议原值和未解析的比赛配置字段保持 unknown；可选原生方法在原调用点保留非空断言，比赛路由 JSON 仍按提供方合同解释，不称新增运行时验证。百人退订采用泛型对象交叉合同，兼容原 Component 对象而不要求它预先声明任务字段。三个适配器与 app 擦除类型及同对象错误别名后执行 AST 保持，序列化进浏览器的函数不新增模块运行时依赖，static 不改。

新增真实模块替换回归验证百人退订沿用原 Promise/任务且只发送一次，切换原生连接后旧任务清理不删除新监听；辅助登录等待跨替换保留原任务，旧连接关闭后清理监听，新连接只登录一次。原客户端 VM 脚本、路由/退订/换桌/回放行为继续由现有测试覆盖，不称已完成真实浏览器回归。玩家面板适配器、shared 热加载器、比赛主控制器/编排、消息处理和旧共享状态扩展仍待迁移。

client-web 的 player-panel-types 和 player-panel-response 随后纳入 strict。玩家身份/座位、规范化资料的数值ID与原附加字段、泛型头像帧/代理对象、国际化标签回调、有限统计字段/分母名称、节点/组件工厂及原统计面板所有权均进入实际类型；app 最后一处适配器热导入连接实际导出，不再维护手写字符串调用视图。

未解释的玩家资料/统计原值仍是 unknown，沿原整数、比例一致性和身份检查处理；规范化资料只保证原检查后的数字 playerId，座位缺失时不将旧 name/imageUrl 谎称为已验证字符串。Cocos 按原调用能力建模，原已存在模板层级、闭包中的面板/统计对象以及头像加载入口保留局部非空断言；Object.create 的头像代理和未改字段的资料副本保留受信合同，不新增运行时验证。新类型仅作类型导入，序列化浏览器函数无新运行时依赖；适配器及 app 擦除类型后执行 AST 保持，static 不改。

新增真实模块替换回归保留头像加载 revision，同一玩家的旧回调和切换玩家/关闭面板后的回调不能覆盖当前头像；统计回归保留原 root/cells/scroll 与滚动位置，刷新后国际化回调读取当前行，原容器替换时只销毁原自有根节点，回到德州恢复原视图。旧场景夹具仅用 declare 补充原动态赋值组件字段，不在生产接口中放宽缺失能力。client-web 的 any 参数及显式 any 已归零，但 app/boot 的共享热加载器依赖链仍未全部 strict；共享热加载器、比赛主控制器/编排、消息处理和旧共享状态扩展仍待迁移。

共享热加载器的 hot-loader-types、hot-loader、hot-source-pins、hot-entry-factory 和 hot-import 随后纳入 strict，hall/hot 与 client-web 的 app/boot 也整链纳入 strict。解析钩子上下文/返回值、内容指纹/存在性缓存、全局 Symbol 常驻注册、Acorn AST、源码编辑/作用域与导出绑定、原生导入选项、模块 namespace、WeakRef/在途 Promise/依赖等待图及单入口自有依赖 Map 均进入实际类型。watcher 直接传递模块泛型，不再将默认动态返回强转为 T。

Acorn 遍历沿解析器结构解释反射取值，原语法分支中已有的节点种类、字符串模块名和非空数组/Map 读取仍有局部视图/非空断言；全局 Symbol 只解释原注册对象，不复制常驻状态或注册额外 hook。compileFunction 的返回沿本编译器生成的 namespace 合同解释，importHotModule/rel/load 的泛型是调用方的模块提供方合同，不新增导出字段验证。为尚未迁移的业务调用保留三处泛型默认 any（rel、importHotModule、HotLoad）；不能据此称所有动态调用方已完成迁移。四个加载器及 watcher 擦除类型和等价属性简写后执行 AST 保持，源解析/散列、缓存容量、参数求值顺序、依赖归属、错误重抛与常驻连接均沿原实现。

原热加载/源码固定/工厂/客户端响应/TS生产边界共123项定向回归通过；新增类型合同和真实 TS 工厂回归，确认同版本并发加载只执行一次、原共享对象身份保持、已接受的旧任务在更新后仍使用旧静态依赖，新任务读取新版本，完成后清理在途与等待图。原旧调用延迟依赖、失败保留旧入口、循环拒绝与模块回收继续由完整回归验证。client-web 自有源码及其加载器入口链现已 strict，但业务消息处理/比赛主编排、旧共享状态扩展和生产 CJS runtime/编译工具内部仍待迁移；保留的泛型兼容默认不等同于完整运行时协议校验。

生产 CJS 链的 scripts/cjs-types、compile-cjs、cjs-runtime、build-prod 和 prod 启动器随后纳入 strict。编译目录/只读成员集合、Acorn 节点/源码编辑/导入与导出绑定、生产包/模块清单、依赖图/指纹、WeakRef/在途求值/常驻任务、原生导入参数、生成工厂和按名称区分的兼容导出均进入具体类型。四个运行文件及新合同均无 any 参数、显式 any、推断为 any 的函数返回或局部变量；生产 CJS 内核的泛型缺省为未知字段的 namespace，不新增动态 any 默认。

require 的内置 Node 模块按真实导出解释；原生成的 manifest/包元数据、compileFunction 包装器和 execute 定义沿本构建器提供方合同，原 Array.isArray 后的导出目录、已有 AST 分支/名字和完成构图后的依赖读取仍有局部视图/非空断言，不新增 JSON/导出验证或更改语法支持范围。CJS 兼容层按其原实际导出建模，不冒充完整原生 resolver 能力。类型只经 import type 使用，runtime 仍通过原 Node stripTypeScriptTypes 生成 .cjs，不把类型模块、test/cache 或运行时 TS 编译器加入产物。四个运行文件以实际 Node 类型擦除后的执行 AST 对照保持，原安全目录检查、生产模式、路径替换、live import、顶层 await、弱缓存上限和旧依赖图归属不变。

原 CJS 延迟依赖/顶层 await/live binding/回收及生产包/路径保护五项回归通过；新增合同和真实 CJS 运行时回归确认并发同版只求值一次、跨业务更新仍沿用原常驻 owner 与同一在途任务、旧/新回调读取各自静态依赖、常驻源码编辑不重建其 owner、求值失败释放 pending 后新版本可加载。原任务最终只完成一次，旧模块回收和不携带 test/cache 的生产加载继续由全量验证。业务 handler/比赛主编排、其他脚本/部署工具和旧共享状态扩展仍待迁移。

Docker 部署的 deployment-types、healthcheck、export-production、validate-deployment 及根 ecosystem.config 随后纳入 strict。服务名称/健康响应原值、PM2 单主进程/环境快照、配置投影、检查结果、Redis 客户端/目录成员、WS 回调和导出路径均进入实际类型；内置 require 与从部署包解析的 ws/ioredis 按安装模块真实导出解释。三个 Docker 脚本及根配置的 any 参数、显式 any、推断为 any 的函数返回/局部变量均为0。

健康 JSON、挂载配置、导出标记和 Redis 注册 JSON 沿原提供方投影解释，未验证原值仍用 unknown；原服务名守卫、至少一个实例的配置校验、可选公开地址和默认 WS nodebuffer 回调仍保留局部视图/非空断言，不新增完整 JSON/地址验证。ServiceConfig 内部仍保留旧扩展，不据此称全部配置字段都已严格迁移。四个运行文件用实际 Node 类型擦除后对照 AST 保持，导出仅写空目录、不导出 node_modules、生产环境/PM2 关闭 watch、健康请求和心跳消息均沿原行为。新合同仅 import type，不复制到生产运行包。

原四项 Compose/挂载导出/真实 HTTP-Redis-WS 校验回归通过。新增合同和真实健康 CLI 回归，在子进程断言原四个服务固定端口/路径后，仅将测试 HTTP 传输导向隔离回环端口；四服务正确响应通过，开发模式/缺失热版本/错误服务/损坏 JSON/缺少资源适配/重定向拒绝，未知服务不发请求。没有占用默认服务端口或访问业务后端，原公开 WS 回归仍只发送1001心跳，不触发玩家或资金操作。业务 handler/比赛主编排、其他脚本和旧共享状态扩展仍待迁移。

比赛编排共用的 shared/tournament-projection-types、tournament-snapshot、tournament-ranking 及 match/admin-match、admin-scope、termination-request 随后纳入 strict；主编排四处和 HTTP 入口一处热导入连接实际模块导出。报名显示/支付显示、暂停/作废/终止投影、淘汰分组与最终名次、可信管理员作用域、Express 请求能力及管理配置原值均进入类型。排序泛型保留输入对象的附加字段与身份，淘汰排序继续按开局积分、数值UID确定唯一名次，不修改输入数组或原玩家对象。

投影视图只描述原读取能力，不代表整个持久化比赛状态已迁移；未解析排期/记录附加值、旧盲注原文、奖项错误信息仍用 unknown，配置数组/请求字段沿原守卫解释。淘汰/最终名次只在原安全整数/唯一性检查后解释数值；终止 scope 的同对象视图不新增校验或复制凭证。主编排的支付、检查点、远端牌桌及事务回调内部仍使用旧兼容类型，不能称 tournaments/create-app 整链 strict。五个辅助运行模块与两处调用文件擦除类型及同对象 scope 别名后执行 AST 保持，原鉴权、费用、退款、暂停和名次检查不改。

原十项名次/管理权限/投影/终止/存储定向回归通过；新增三项合同、真实投影模块替换和管理作用域 HTTP 替换回归。新旧投影均读取当前报名状态，原 registrations/收款凭证/桌列表/时钟仍归原对象；已接受的管理请求保留原代理作用域，新请求使用新配置凭证，旧凭证拒绝且原请求不重放；actor 仍只含原可信角色和代理，不持久化输入附带 token。主支付/检查点编排、其他消息处理和旧共享状态扩展仍待迁移。

比赛报名/退赛/复活的 registration-types 与既有 payments 模块继续收紧。原 processEntry 循环移为 payments/processRegistrationPayment，通过调用上下文接回原事务函数、paymentEntry、通知、时钟、校验和支付对象；不是新增仓库/锁/状态容器。原支付适配器不变，payments 已有热工厂继续承载该函数，新增合同纳入 strict。循环擦除类型后逐语句 AST 与原实现一致，主编排除类型外仅新增同对象事务别名及原 processEntry 的委派，保留版本化依赖所有权。

报名/复活记录、有限状态、尝试序列、原始费用计划、泛型事务结果和开发支付工厂合同进入实际调用。未知回执字段/异常信息仍用 unknown，经原身份/币种/金额/票据抵扣检查处理；局部 receipt 视图不冒充运行时验证。registrationTransaction 只解释现有 withMatch 的报名视图，不声称整个仓库文档/事务回调均已严格迁移。报名/退赛/复活调用开始使用具体参数和回调，派奖仅将回执局部字段改 unknown，其完整状态/检查点/排期仍待迁移。生产不静态导入开发实现；开发支付合同在测试对照真实导出。

原117项 match 回归在搬移前后均通过。新增三项合同/真实支付模块替换/无效回执回归：旧扣款挂起时取消比赛，替换后的旧调用继续沿原计划全额退款，原注册 Map/计划/收款回执归属保持，当前模块处理终态不重复扣退款；资金调用均位于事务回调之外，原权威操作可取得同一比赛锁。字符串金额、错币种/键、空退款、少退和已扣款后谎称未支付均保留原 pending/refund_pending，不保存为确认成功。无新增资金请求身份、日志重放或报告重试。

比赛派奖的 award-types 纳入 strict，原 awards 流程继续移入既有 payments/processTournamentAwards；主编排只委派原事务、runtime、支付、参与者/名次验证、通知与错误工厂，不新建仓库/任务或模块归属。奖项配置原文、有限奖项状态、计划/回执、泛型事务结果、完成标记、结果通知与清桌接口实际进入类型，payments 原扣退款实现保持。原运行时动态 tournamentTables 在委派处保留局部同对象能力视图，不代表 GameRuntime 旧扩展已完成迁移。

奖项 JSON 沿模板校验后的提供方合同解释，金额和票据仍执行原 Number 转换，不新增运行时解析校验；未知回执字段经原请求键/金额/币种/门票检查后确认。已建奖项集合和已结束比赛分支保留原非空合同，未将全部比赛状态谎称为已验证。逐语句比较确认原 awards 算法执行 AST 保持，原 payments 中其他函数不改，主编排除类型外只新增委派；单批32项、原计划身份、已付标记、通知版本及清桌确认顺序保持。

现有120项 match 测试通过。新增四项合同/真实热模块替换/无效回执/单批边界回归：首笔派奖挂起时替换模块，旧调用完成后保存原 paid/receipt，通知丢回复后新模块只重送通知，不重新付款；清桌丢回复后沿原标记再次清理，确认 released 才移除桌投影。错名次在建计划前拒绝，错键/字符串金额/错币种/错票据仍 pending，不通知或清桌；33项奖励分两批完成且奖项计划不因后续配置变化重建。主检查点/排期/比赛状态及其他消息处理仍待迁移。

比赛检查点的 checkpoint-types 纳入 strict，原 pollChecked 流程移入已有 tables/processTournamentCheckpoint，主编排经实际热导出委派原事务、tableRequest、通知/广播、资金待办处理、时钟及名次校验。结算玩家/桌分配、版本、入桌凭证、状态回调和控制操作进入类型，依旧沿用当前 withMatch 和已存在的 tables 热工厂，无新实例/检查点归属。完整流程逐语句 AST 与搬移前一致，tables 原有接口不改，主编排除类型外只增加导入和委派。

revision 保持 unknown，不新增整数化/排序或变更原等值判断；远端玩家/桌结构沿原提供方能力解释，原 ready 后成员、已保存名次/JSON和数组存在性仍有局部视图/非空断言。原名单/安全整数/积分守恒/开局筹码/唯一分桌/房号和入桌凭证检查仍决定推进，类型不代替完整远端 JSON 校验。动态 runtime 与 store/牌桌成员在委派处保留同对象能力视图；整个主比赛状态和事务仓库尚未全部 strict。

原124项 match 回归通过，新增四项合同/真实替换/陈旧在途回执/错误响应回归：丢 advance 回执后沿同一已保存检查点与复活请求键推进，不重算已淘汰名次，复活只授予原初始积分一次；旧版本在途回执不能覆盖更新后的 revision。错误名单、积分不守恒、无效开局筹码、重复玩家/桌和房号不一致均不提交检查点/名次变更。测试事务夹具在回调成功后提交副本、失败不保存，确认后才删除检查点；不从日志恢复比赛或重放资金。排期/开赛/故障管理及其他消息处理仍待迁移。

比赛开赛/故障管理的 lifecycle-types 纳入 strict，原 start、voidRunningMatch、invalidate、closeInvalidTables 与 tableRequest 五个函数移入既有 tables 热模块，主编排接回同一事务、runtime、通知、时钟、作废回调和退款待办处理。实例/进程归属、开赛桌数组元数据、失败计数/首次时间、作废诊断/终止原因、原奖项/报名状态和有限控制操作实际进入类型。五函数逐语句 AST 与原算法一致，tables 原函数不改，主编排只增加类型及委派，未增加工厂或状态所有者。

运行时动态 store/牌桌/日志在委派处保留同对象能力视图；按操作取出的原生牌桌方法保持接收者 this，参数仍按原 ...args 与实例归属传递，未知错误字段/原回执保持提供方投影，不新增完整远端验证。原已知开赛名单/桌数组及旧行获取分支保留非空断言。启动失败仍在原事务保存作废决定，清理/退款位于提交后；原连续错误次数与超时两个门槛不改，状态丢失/完整性失败/进程更换继续原作废规则，不恢复日志或重开旧比赛。

原128项 match 回归通过，新增五项合同/成功归属/跨真实替换的部分开赛失败与超时历史/原作废诊断回归：部分开赛失败跨替换只分桌一次，作废先提交、清桌丢回复后重试且原支付键只退款一次；新模块沿旧 firstSeen/count 累积，到原次数和时间边界才作废。作废保留原桌/检查点诊断和收款计划，复活请求进入退款，只取消未付奖项；已有作废不覆盖原因，已付奖励不改。控制方法 this 与原实例参数经真实调用断言；排期/暂停/完整事务状态与其他消息处理仍待迁移。

比赛管理编排的 management-types 纳入 strict，原 cancel、drain、syncPause、setPause、archive、removeDraft 与 terminate 七个流程移入既有 admin-match 热模块。管理快照函数原实现不改，主编排通过即时构造的调用上下文接回同一事务/runtime、支付处理、暂停同步、权限/终止验证、作废与通知函数；没有新增常驻状态或模块归属。暂停版本/确认、操作者、历史/归档记录、终止回执和有限状态使用具体类型，原生命周期视图的附加诊断字段保留 unknown，未把完整比赛文档称为已校验。

paused 和终止 scope/reason 保持未知输入，经原布尔值、角色/代理/原因检查处理；暂停/归档的 actor 仍由原已鉴权入口提供，持久化仅取其 agentId/kind，不保存附带凭证，也不在迁移中新增权限流程。原 state/clock/终止分支的非空合同和动态 runtime 注入保留局部视图。七个流程的执行 AST 与原来一致，管理员投影及 tables 运行函数不改，主编排只增委派与同一调用上下文；暂停版本和回执检查、首次终止原因、状态/资金保护与操作顺序保持。

现有133项 match 回归通过。新增五项合同/暂停跨真实替换/旧暂停回执/管理终止跨替换/取消归档草稿回归：丢失暂停回执后沿原版本重试、历史只记录一次且保留原 actor；旧确认不覆盖新命令，终止决定先提交、清理异常后新模块继续原原因与原退款键，改变原因拒绝且不重付。取消不能用于在局比赛，终态重试不覆盖取消原因，归档保留报名，草稿只有无资金/报名/桌记录才可删除，删除通知仍经原 match 频道。排期、主事务状态/广播及其他消息处理仍待迁移。

比赛排期与事务/广播的 orchestration-types 纳入 strict，原 notify、withMatch、flush、saveSchedule 和 tick 五个流程移入既有 schedule 热模块。原日期/DST算法不改，主编排通过实际模块导出委派并使用具体仓库文档/泛型事务回调，报名通知的旧窄视图仅在原调用点解释为完整事务记录。排期配置/模板、场次身份、报名状态、待发送信封、序列和调度回调均进入类型；五个流程执行 AST 与原来一致，未增加调度器/仓库/锁或常驻副本。

仓库原始文档在业务选择边界沿既有持久化合同解释，不将远端 JSON 谎称为已验证；排期输入的种类/时区/时刻保留 unknown，并由原 scheduleSlot 校验和转换。模板 prepare 返回未插入的草稿，不要求它已有比赛ID。主状态保留 unknown 附加字段，旧配置/用户历史/管理入口与部分动态业务仍待迁移；不是 tournaments 整文件 strict。原 withMatch 继续用包装 value 区分缺失比赛与回调返回 null/undefined，回调完成才提交；广播仍先发送再 shift，Redis失败不清队列，全快照仅合并旧快照，金融报告一次性 ES 写入规则不变。

原138项 match 回归通过。新增四项合同/真实调度替换/挂起事务/广播队列回归，使用实际开发仓库/种子和比赛模板服务：新旧调度并发仍只建原场次，旧排期快照和跨代理修改拒绝；挂起事务完成后新版本回调读取其结果，原队列归属保持。发送失败保留原信封，替换后继续发送，快照合并保留其他事件和序列；无效ID/缺失比赛不执行回调，原错误身份保留。新夹具最初错误假定开发仓库为空，已按既有种子行数计算新增场次，不改变原仓库/种子行为。实际生产存储事务及原回收继续由完整回归覆盖。

比赛配置服务的 services/match-types 与 services/match 纳入 strict，主 tournaments 的 matches 参数接实际服务 prepare 导出。固定可写字段白名单、原输入/已转换费用人数筹码、存储行/补丁、奖励模板及事件发布进入具体类型；服务 runtime/store 只在原注入边界作同对象视图，require/热导入及持久化方法不改。服务和主调用文件擦除类型及同对象 runtime 别名后的执行 AST 保持，原校验、数值转换、默认值、字段锁定和发布顺序不变。

费用/人数/筹码只在原 Number 与安全整数检查后声明为 number；currency、game_type/room_type、展示字段、原 state 和读取的历史配置仍保留 unknown，不能因为默认值或比较成功就宣称其原值已变成字符串/数字。prepare 的类型只说明原归一化结果；未插入模板不假设已有ID。生产存储行按原 data-center 合同返回，update 缺失仍可返回 null，发布继续原 envelope 解释；没有新增 JSON 校验、请求重试或资金调用。仅用到扣退款的旧测试明确标注其不提供 prepare 能力，三处旧测试的已创建 start_time 仅补局部数值视图，生产签名不放宽。

原142项 match 测试通过；新增四项合同/边界校验/真实模块替换/锁定更新回归。准备只投影白名单且不修改输入，已校验数值进入类型、原未知展示对象引用保持；无效费用/筹码/人数/奖励/初始状态在写库及发布前拒绝。真实服务替换时原挂起 insert 只执行一次，新旧服务读取同一存储行，原通知按一次操作发布；在局编辑只修改展示字段，跨代理/终态修改拒绝，状态迁移保持原数字 switch 语义。管理元数据、用户历史及 HTTP/启动入口等动态边界仍待迁移。

管理元数据的 services/meta-types 与 services/meta 纳入 strict，HTTP 入口的元数据热导入接实际导出。门票输入/库存投影、发券请求、汇率/奖励/盲注仓库结果、可选 gateway/bus 和开发排期引用进入具体类型；runtime/store 仅在原注入处按能力解释。原元数据代码和入口擦除类型及同对象 runtime 别名后执行 AST 保持，发券鉴权、库存保护、奖励/盲注校验及存储后发布顺序不改。

币种在原 regex 中有隐式转换，原币种值仍保留 unknown；汇率及奖励原文不增加转换或解析，精确票据汇率仍调用原 helper。已存在行和发行回执按提供方合同解释，issueTickets 返回 unknown，不谎称所有动态回执已验证；开发排期 payload 只取原 blinds_id 投影。元数据更新缺失行分支/可选广播原行为保留，不添加新重试或外部调用。发券主体仍由原管理入口供给，原 gateway 先核对代理再写入。

原146项 match 回归通过；新增四项合同/真实发券挂起跨替换/发布失败跨替换/校验与引用保护回归。真实开发仓库库存和请求防重跨模块替换保持，重复原请求不重复发券，冲突/跨代理/停用后新请求拒绝，旧成功请求仍可查询；存储成功但发布失败后不重写/补投，下一次明确更新才发布原元数据事件。汇率原精度、门票发行量/剩余库存、盲注被排期/比赛引用保护和数字删除ID语义保持。新夹具漏设草稿状态导致删除测试失败，已明确设为原允许的草稿状态，不改生产删除规则。用户历史、主编排剩余动态边界和 HTTP/启动入口仍待迁移。

比赛主编排的 tournament-service-types 与 tournaments 整文件纳入 strict。运行时配置/仓库/支付/牌桌、gateway 鉴权与登录资料、历史输入/响应、身份范围及剩余管理回调实际进入类型；所有业务热导入连接实际导出或已对照的开发工厂合同。原公共入口仍接 GameRuntime，内部只将原对象按已使用能力解释，不替换其仓库、连接或资金 owner。主文件和新合同无 any 参数、显式 any、推断为 any 的函数返回或局部变量。

原鉴权回执/身份与时间范围校验保持，未验证的 query、远端 revision/资料和附加字段仍为 unknown；历史 query 的可信身份及币种在原 scope 构造覆盖客户端字段。原 string/object 登录币种仍按旧 symbol 读取，不新增归一化。旧持久化历史状态和原报名/全局状态窄视图只在原使用边界解释，非空报名/牌桌与动态 runtime 注入保留局部断言；strict 不等于完整远端 JSON 验证。开发工厂只经原 dev 分支加载，生产依旧由 gateway/data-center 查询历史，不添加本地结果仓库。主编排擦除类型/同对象 runtime 别名后执行 AST 与原来一致，无新请求/存储/重试或权限流程。

原150项 match 测试通过，新增四项合同/真实主模块替换的在途身份和生产历史/开发历史只读回归：无效身份与非法范围在 gateway 调用前拒绝，原鉴权挂起跨替换仍完成原结果；生产只调用原 gateway 历史一次，用可信 user/agent 和登录币种覆盖原伪造字段，不读取本地比赛，保留提供方响应身份。开发只读已有报名，外代理/未参赛玩家返回空，单场/列表及原输入保持，不增加资金或参与记录。fixture 的 authenticator 明确声明其实际 boolean/numeric 响应，不降低生产未知回执检查。HTTP/启动入口和其他服务的动态边界仍待迁移。

match 的 http-types、create-app、hot 与 boot 纳入 strict。Express 请求/响应/中间件、未知 JSON 字段、原管理作用域和行、热入口导出/监听器、worker 以外的常驻单服务启动与调度器状态进入类型；原 watcher 使用 shared/HotWatchOptions 泛型和具体模块返回。业务热导入连接真实导出，尚未迁移的管理页面仅通过其原字符串导出合同消费，不据此称页面内部已 strict。四个文件无 any 参数、显式 any、推断为 any 的函数返回或局部变量。

请求 body 保留 unknown 字段，不新增解码/权限流程；原作用域/匹配行在原鉴权和路由中间件之后解释，paymentType/draining 的局部视图仍由原业务布尔/支付方式校验拒绝错误值。缺 Redis 时仍由原目录工厂报错；错误处理保留原 status/message 投影与5xx日志。runtime/config/仓库/原 busy-loop 在注入边界沿原能力解释，监听器和旧应用不替换。三运行文件擦除类型/同对象 runtime与错误别名后 AST 保持，不新增字段校验、监听器、重启或定时器；可回收页面与旧共享扩展仍待迁移。

原154项 match 回归通过，新增三项合同/真实HTTP应用替换/忙碌调度器回归。同一 HTTP listener 切换新 app，旧鉴权挂起请求完成、保留旧app仍可服务；403、无效支付参数400、坏JSON400、页面和历史 no-store 保持。真实替换保持原 loop/timer/busy，原任务完成前不运行新任务，之后使用新回调。新夹具最初未释放鉴权门闩就等待后续错误请求，已修正测试释放顺序后通过；不修改生产鉴权或锁。原真实启动/PM2/CJS与完整调度覆盖继续由全量验证。

管理页面辅助函数的 admin-client-types、admin-requests、admin-submissions 和 admin-refresh 纳入 strict；页面/表单模板模块也显式纳入 strict，HTTP 页面热导入改接实际导出。身份、请求选项/最小响应、AbortController Map、泛型返回/表单回调、有限刷新类别和带 Scope/View 的票据实际进入类型，六文件无 any 参数、显式 any、推断为 any 的函数返回或局部变量。原 rel 泛型兼容默认仍保留；不因参数统计为0就称所有动态值/嵌入脚本已完整迁移。

请求 JSON/错误消息仍沿原 envelope 投影解释，默认数据 unknown，显式 T 是调用方提供方合同而非运行时校验；提交锁的 key 保留原任意对象/字符串能力，Promise 结果按 Awaited<T> 传播，背景票据继续可为 null。三个序列化辅助函数只 import type，保持浏览器执行自包含；实际 Node 擦除类型后执行 AST 与原来一致，页面模板/表单字符串及业务代码未改。模板字符串里的其余浏览器 JS 还需后续抽成有类型函数，当前不称页面内部脚本整体已 TypeScript。

原157项 match 测试通过，新增三项合同/独立 VM 序列化/真实请求模块替换回归。切换身份不取消或重发已发送修改，原请求保存旧凭证/载荷，完成只释放其原表单锁并拒绝过期显示；旧解码跨替换失效后不会删除新控制器。刷新票据与表单结果带真实泛型，默认请求数据不允许直接读字段。旧测试五处读取待拒绝结果仅补原错误标记的局部视图；新类型测试按实际先取未知结果再验证字段读取拒绝，避免上下文泛型推断使预期错误无效，不放宽生产签名。旧模块回收、页面完整脚本语法和UI行为继续由原全量覆盖。

管理表单模板中的字段定义、localDate、inputField、buildMatchFields、mergeFields 和 cleanMatch 已从直接嵌入的 JS 字符串移为实际 TypeScript 工厂 createAdminFields，位于原可回收 admin-forms 模块，admin-field-types 纳入 strict。DOM 容器/控件、有限字段类别/元数据类别、字段元组、未知配置数据和 getter 使用具体类型；不是只给模板后缀或外层补类型。工厂序列化进原页面并只 import type，无新增模块归属或原生 ESM 历史缓存链。

原 DOM 赋值的隐式字符串转换在类型上通过局部视图解释，不额外调用 String 或改变原值；JSON配置/选项原值保持 unknown，原字段/整数/日期检查继续执行。metadata 改由原页面当前状态 getter 读取，避免更换身份后工厂保留旧选项。原六段算法擦除类型并将 getter 对照原变量后 AST 保持；页面其余脚本单独对照 AST 保持。状态变量初始化先完成再安装工厂，所有原事件/请求流程保持；其他页面异步编辑、列表与定时器脚本还待后续抽取，不称整页已完成。

原160项 match 回归通过，新增四项字段/合并/独立VM序列化/真实模块替换回归：锁定配置仅留名称/说明可编辑，原缺失选项补ID且停用选项隐藏，当前元数据/排期省略日期保持；未改字段与disabled字段不写回，改奖励模板才清原award_json，日期/整数/勾选及运行字段清理保留原行为。旧控件和输入修改跨模块替换保持，新工厂可合并原控件，旧工厂也读取新metadata。DOM测试仅模拟原使用能力和value的原生字符串化，未称真实浏览器验证；初版夹具参数属性不被Node strip-only支持，已改普通字段初始化，不修改生产规则。

管理页面的 fetchMetadata、openMatch 和 readMatchFields 已从模板字符串移入原 admin-forms 可回收模块的实际 TypeScript 工厂 createAdminMatchEditor，admin-editor-types 纳入 strict。元数据集合、页面版本/身份、DOM元素、配置基线和字段函数使用具体类型；页面通过访问器继续操作原 metadata/计数/ID/originalMatch 变量，不新建独立状态或改变原 reset/关闭事件。

原 metadata Promise.allSettled 容错、身份/版本检查、先标记loading再等待/渲染，以及 JSON.stringify 比较差异的顺序保持。远端元数据集合和编辑JSON沿原提供方视图解释，不新增运行时形状校验；工厂只 import type，可独立序列化执行。三段算法擦除类型并将状态访问器对照原变量后 AST 保持，页面其余脚本另行对照 AST 保持；原 JSON 属性顺序比较也未改为深度等价比较。其他操作列表/模板编辑/定时脚本仍待抽取，不称整页完成。

原164项 match 回归通过，新增四项请求竞态/切换关闭/真实热替换与身份重置/独立VM配置差异回归。新读取覆盖旧metadata，失败可选集合仍回空；旧目标或关闭版本不渲染、不解除当前loading。原页面访问器在换模块/身份后读取新状态，不恢复旧metadata；保存只返回原JSON差异并清运行字段、奖励切换清原详情，disabled/基线/当前控件保持。VM测试最初直接deepStrictEqual比较跨realm对象，已按实际JSON提交数据比较序列化结果，不修改产品对象或字段行为。测试未使用真实浏览器或生产后端。

操作表单的 openOperation 和 openIssue 已从原模板字符串移入同一 admin-forms 可回收模块中的实际 TS 工厂 createAdminOperationEditor，admin-operation-types 纳入 strict。操作版本/ID/基线、原门票发放请求、DOM控件、字段方法、元数据加载及随机数能力有具体类型；原状态变量通过访问器回接，发券请求编号和正在编辑的数据仍归原页面。

配置字段/排期JSON保持 unknown 与原提供方视图，DOM赋值保留原隐式转换；不新增验证或保存逻辑。门票随机数通过延迟回调调用原 crypto.getRandomValues，保留原接收者和仅打开表单时取随机数的时机。原两函数擦除类型/状态访问器/随机数委派后 AST 对照一致，其余页面脚本 AST 保持。表单对象种类仍沿原分支判断，未把未知接口JSON称为完整校验；列表、提交事件和定时器仍待抽取。

原168项 match 回归通过，新增四项配置/异步切换关闭/真实模块替换与身份重置/独立VM发券回归。排期原载荷进入match字段并保留原基线，门票remain只读、汇率精度和奖励详情保持；旧排期响应不会覆盖新表单或解除关闭版本loading。原访问器跨身份/模块读取新状态，门票每次明确打开才生成一条32位随机请求键，用户改控件不改原请求，重新打开才产生新编号，不调用发券接口。DOM夹具的value读值显式声明string以匹配浏览器能力，未改变生产转换；测试不等同真实浏览器运行。

操作配置保存与发券提交的两段 onsubmit 已从字符串移入原 admin-forms 中实际 TS 工厂 createAdminOperationSubmissions，admin-save-types 纳入 strict。最小事件、操作状态访问器、JSON投影、DOM容器、原表单锁与请求/确认回调有具体类型；页面仍安装原两次事件处理器，普通保存和发券分流保留原次序，无新锁或请求身份。

JSON与嵌套排期 match 保持原提供方视图，未增完整解码/业务校验；原merge/clean、PUT/POST及路径选择、状态/ID清理、editorRequest finally检查与关闭/刷新/提示顺序保持。原发券键仅从既有state读取，失败不清除，成功才清除；事件函数只import type可独立序列化，使用原访问器与表单锁。两段handler擦除类型/访问器后AST一致，剩余页面脚本与两次事件赋值另行对照保持。

原172项 match 回归通过，新增四项保存/发券失败重试/真实模块替换/独立VM回归。配置提交删除运行字段和排期内开赛状态/时间，精确汇率和未知扩展保持；重复提交只有原一个在途请求。发行失败保留原请求编号供明确重试，无自动重发/隐藏/刷新；新模块沿原锁等待，旧返回不关闭新编辑器或清除新发券键。身份变化和损坏JSON不改变当前UI，原错误在有效范围内重抛，完成后释放原锁。列表与页面定时脚本、其他比赛/盲注表单事件仍待抽取，不称整页完成。

比赛/盲注新建、提交和关闭六段事件已从 admin-page 模板移入原 admin-forms 中实际 TS 工厂 createAdminMatchEvents，admin-match-event-types 纳入 strict。原状态计数/ID/时间偏移、DOM元素、最小事件、配置差异与原请求/表单锁回调均有类型；页面通过原变量访问器安装六个事件，openMatch/readMatchFields 延迟回调以保持原声明和初始化时序，不提前读取 managementScript 中尚未初始化的工厂变量。

盲注 JSON 保持 unknown，继续原解析和后端校验，无新业务规则；newBlind 的默认两级盲注、新比赛原初始参数/服务器时间偏移、PUT/POST路径和保存后的关闭/刷新顺序保持。原blindId允许原存储ID视图，版本/时间计数为数值；提交继续原scope和版本检查，不引入自动重试。六事件擦除类型/访问器后AST一致，原页面其余脚本及六事件赋值数量/位置另行核对；其他列表、公共UI控制和定时脚本仍待迁移。

原176项 match 回归通过，新增四项独立VM默认值/盲注保存失败重试/真实模块替换旧保存/身份与关闭回归：原盲注和校正时间保留，配置差异对象原样转发；重复提交只请求一次，原错误重抛且锁释放，坏JSON不发请求。跨模块关闭并打开新目标时沿原form锁，旧响应不再隐藏/刷新新编辑器；新保存使用新ID，身份或关闭版本变化同样拒绝旧结果。测试仅用原锁与DOM/请求/VM夹具，不调用真实资金或生产后端。

公共页面 notice/run、编辑器loading/提交锁、请求范围finally检查、按钮和cell九个函数已从admin-page字符串移入原admin-forms的实际TS工厂createAdminUi；原pageTimer创建/退出清理移入installAdminPolling，admin-ui-types纳入strict。DOM、未知错误消息、scope/刷新票据、原锁、轮询状态/回调和计时器能力有类型；页面通过原状态访问器及延迟原生timer/event委派连接，不新建请求归属。轮询仍只安装原一个计时器，pagehide仍清原句柄。

错误字段/JSON回执仍unknown和原投影，viewRequest泛型是提供方合同；原run吞过期显示/显示当前错误、busy与loading同时控制按钮、editorRequest/viewRequest在finally检查、按钮保存原scope与textContent渲染保持。轮询保留原每秒检查、5秒请求间隔、document.hidden/tab/token条件、前台/后台票据互斥、服务器时间偏移及finish顺序。九函数和timer/cleanup擦除类型/原状态访问器后AST一致；页面其余脚本AST保持。API路径旧测试按新工厂安装边界截取同一原API代码，不减少URL/凭证断言；原编辑锁测试继续执行序列化函数体。

原180项match回归通过，新增五项UI/独立VM按钮/真实替换锁与身份/请求finally/轮询回归。旧任务完成不解除新loading，身份切换不显示旧错误或执行旧按钮，新模块仍沿原表单锁；原文本不作为HTML插入。轮询在隐藏、非比赛tab、无凭证、当前读取或未到边界时不发新请求，完成保留原时间偏移，pagehide清timer；仅测试控制计时/DOM能力，不等同实际浏览器或网络。列表/身份重置/导航等其他字符串脚本仍待迁移。

身份重置、页签切换和操作种类/新建/关闭导航五段逻辑从页面字符串移入原 admin-forms 中实际 TS 工厂 createAdminNavigation，admin-navigation-types 纳入 strict。原全部页面集合、ID、基线、元数据、发券请求、版本/时钟、DOM分组和导航回调均有类型；访问器读写原变量，不复制页面owner。reset保留一个原位置的薄委派供早期请求工厂引用，loadOperations/openOperation延迟调用，维持初始化时序。

原reset完整清理范围、计数递增、lastRefresh更新、notice与refresh失效顺序保持，switchTab仍只切可见页并运行原load；操作类型更换仍递增编辑版本、关闭/清列表再加载，新建/关闭不接管另行安装的发券请求清理监听。五段逻辑擦除类型/原状态访问器后AST一致，页面其余脚本另行对照保持；导航不新增鉴权或请求取消，由原AdminRequests/AdminRefresh分别管理。

新增四项独立VM完整清理/导航票据与可见性/真实模块替换身份请求/旧编辑响应回归通过。旧读取被原请求工厂中止且拒绝过期值，已发修改不取消/重发；旧元数据/编辑响应不能恢复重置后的控件/状态。原集合替换和精确版本增量、空textarea及隐藏表单保持；新建/关闭只执行原动作。代码提取时错误改写同名对象字面量键已立即修正并通过AST检查，DOM测试夹具补全原classList.remove能力；不改变生产页面规则。列表渲染/加载和少量绑定脚本仍待迁移。

比赛状态展示、比赛/盲注渲染、列表load、资金诊断和操作loadOperations六段逻辑已从字符串移入原admin-forms中的实际TS工厂createAdminLists，admin-list-types纳入strict。行投影、原集合/偏移/版本、筛选与DOM、刷新票据、原管理按钮和请求函数有具体类型；factory通过原状态访问器和延迟打开回调连接，不改变页面初始化或模块归属。

远端行/排期JSON仍是原提供方视图，未解析字段unknown，状态钟/数值只按原服务投影解释，不新增JSON验证或归一化。原filter、pause/late倒计时、按钮条件/确认/原因、文本渲染、盲注解析容错和scope/operation版本检查保持；finally只结束原票据。六算法擦除类型/访问器后AST保持；提取时局部显示state遮蔽外层参数已通过页面状态别名修正，未改原局部state或条件。页面其余AST保持，剩余启动和事件绑定仍需类型化。

原189项match回归通过，新增五项状态筛选VM/管理与文本诊断/盲注容错编辑删除/真实替换旧读取/操作种类身份回归。暂停延迟报名/归档待办原筛选与动作保持，原确认拒绝不发请求，文本不当HTML；坏盲注JSON继续原空数组fallback，非数组显示原配置错误。跨模块旧读取不写新集合/不释放新票据，原操作载荷/精确路径保持，停用门票无新发放按钮，种类或身份变更后旧结果不提交。仅DOM/请求/VM/模块替换夹具，无实际管理资金或生产后端操作。

管理页面剩余启动状态、访问器桥接和事件绑定已实际移入原admin-forms的startAdminPage，新增admin-bootstrap-types纳入strict。DOM ID到控件映射、集合/元数据/基线/发行请求、版本、原生浏览器能力有实际类型，十二个工厂通过typeof import连接真实导出；不另建业务模块归属。admin-page只保留HTML和序列化的严格模式启动调用，managementScript字符串脚本已移除，浏览器业务逻辑现由实际TS函数产生。

原47条启动语句擦除类型后与原脚本AST一致，状态初始化、延迟回调、事件覆盖/安装顺序、原一个计时器和两次pagehide监听保持。顶层严格模式继续覆盖序列化函数；原生方法仍延迟委派，crypto.getRandomValues保持原this。启动函数增加返回原控制器，供隔离测试驱动，页面不使用返回值。DOM断言只说明既有HTML合同，不新增运行时DOM或远端JSON校验，也不改变鉴权、请求或业务校验。

新增四项执行真实生成页完整脚本的VM回归，覆盖无请求初始化/比赛盲注排期编辑、凭证切换清界面及中止旧读/不取消重发已发修改、退出清理定时器/拒绝晚结果及新请求、旧刷新不覆盖切换后的列表。原代理路径测试改用完整页面夹具，原URL/请求头/载荷断言保留。夹具补全标题标签与structuredClone，不改变产品代码；仅使用DOM/请求/计时夹具，没有真实浏览器、后端或资金操作。其他服务的动态类型边界仍需继续迁移。

hall的room-pool及新增room-pool-types已纳入strict。原十一个内部action关联其实际结果：普通牌桌/分桌、带入未释放投影、百人代理owner/大厅卡片、钱包与其他查询。凭证和选择参数保留unknown输入，节点接实际GameServerNode，原socket响应与一次完成函数、牌桌占用比较、Redis游标和最小runtime有具体类型。create-app/fair-code/user-center三处导入接实际导出，删除旧HallCenterRoomPool手写合同。

成功响应仍按原game-server提供方投影解释，不新增JSON解码规则。未验证的历史/面板/策略查询、扩展字段、钱包金额和错误code保持unknown；原Error构造/Number转换不被类型断言替换。目录运行时和开发用户中心仅在原注入边界解释同一对象，不复制状态。原临时socket、三秒超时、实例匹配、一次完成、关闭清理和原错误保持；带入优先、同桌重连、排空、新桌80%扩散、分配游标及百人鉴权归属不变。五个已有文件擦除类型后AST与迁移前一致。

新增四项类型合同/真实隔离WS响应/带入保护/真实模块替换回归，覆盖数字ID及未知扩展不混用、单实例快速路径原样返回、坏JSON/信封/实例和原错误code拒绝且不重试、未释放或跨池带入拒绝分桌、旧挂起socket在替换后保留原凭证并只完成一次，新模块请求独立。既有分片/同桌重连/原owner不可用和百人代理唯一房间回归继续覆盖。仅回环WS与模块替换夹具，无生产后端或资金操作；hall其他业务与启动边界仍待迁移。

hall的web、room-list-refresh和新增web-types已纳入strict。Express应用/请求/响应/next、未知query、服务配置、最小Host输入、原资源缓存与地址/owner函数均有实际类型；create-app和刷新适配器导入接真实导出，HTTP运行时只在原配置注入边界解释同一对象。开发补丁的字符串能力由生产侧最小合同描述，测试对照真实开发模块；不能静态引用cache类型，否则剔除test/cache后的部署上下文检查会失败，已改为仅在原dev分支动态加载。

三原文件擦除类型后AST与迁移前一致。URLSearchParams的局部视图只说明原构造器输入，数组/对象仍按原JS语义字符串化，不增加query验证或归一化；资源回调里的client_url非空视图沿用原guard，不创建新配置快照。原token覆盖、openId/default参数、跳转/next和no-store、mtime缓存更新顺序、iframe地址转义及静态资源职责保持。开发补丁和共享端点桥内部的浏览器字符串脚本仍待抽取，不能把此包装层迁移称为其内部已TS。

新增四项合同/真实HTTP/真实模块替换/布局保护回归，覆盖未知query不当字符串、最小配置和地址类型，重复参数保原字符串化、原凭证跳转不循环/无效路径交后续路由、Next数据接口，以及同一listener替换应用后旧挂起资源请求沿原iframe origin、新请求取新origin。隔离复制的真实资源在mtime改变后重新适配，原static保持只读；不匹配的布局仍报错，嵌入地址小于号转义保持。仅隔离HTTP/资源副本与模块替换，没有真实浏览器、资金或线上操作。hall其他业务HTTP/常驻启动和game-server动态边界仍待迁移。

hall的match-client、fair-code、smart-bet及新增forward-types已纳入strict。比赛转发的四个原action、未知输入/JSON信封/元数据/快照、原store最小能力，公正码凭证/查询，固定投注参数/JSON字段视图/动作映射和空市场/个人列表联合均有实际类型；create-app三处动态导入接实际导出。原空市场测试增加实际形状断言后读取字段，未放宽生产返回类型。

四原文件擦除类型后AST与迁移前一致。配置/缓存的非空视图只说明原注入合同，比赛data依原循环解释为Iterable，返回及元素仍unknown；智能JSON字段视图不等于完整验证，原JSON.parse、Number及非法输入分支保持。比赛仍五秒超时/单次POST，dev先metadata再snapshot，元数据和快照都进原常驻store；HTTP及远端错误code和msg不被类型转换。固定策略仍只转发原list/detail/create/stop/delete，原生好路保持原空市场或拒绝；公正码仍只保留原四个数值错误码，不以断言把字符串错误码当数值。

新增五项合同/真实HTTP/真实WS/真实替换回归，覆盖未知远端值不当已验证数据、支付类型默认及原凭证、元数据顺序与快照对象身份、错误不重试/不写缓存、固定操作与附加字段原样转发、fallback和无效操作不发请求、公正码非法参数在传输前拒绝/原错误白名单，以及替换期间旧报名只一次、沿旧凭证并使用原sink。原快照序号由store继续判断，转发不接管顺序恢复；没有新账户/资金流程。测试仅隔离回环HTTP/WS和实际模块替换，hall缓存/主HTTP/启动及其他动态边界仍待迁移。

hall的store及新增store-types已纳入strict，比赛/玩家/分桌/元数据行、四种Map/原序号、消息与JSON局部视图、旧store挂接能力及房间集合均有实际类型。未知ID/状态/附加字段仍unknown，Number只用于原cache key；房间沿实际RoomConfig提供方合同，旧扩展any边界仍在。create-app两处导入接实际导出，挂接保留调用方额外能力与原对象，只在原symbol key访问处解释已有元数据状态，不要求调用者实现任意symbol索引。

两原文件擦除类型后AST与迁移前一致，不新增复制或运行时验证。原快照序号小于则拒绝、相等仍接受，删除清序号后允许原重建路径；只清该比赛玩家/分桌，不改其他比赛。奖励/盲注替换只更新传入的集合，重复挂接沿原symbol状态保原wrapper和callback绑定；原JSON解析catch与旧callback错误处理范围保持。原store由boot常驻且监听跳过，未新增在线替换状态容器能力。

新增四项合同/引用/快照序号删除隔离/实际模块版本挂接/损坏消息回归，确认原行和房间数组引用、未知字段不当已归一化值、旧序号阻止晚快照/同序号更新、删除后计数重置、元数据原引用/缺失集合保持，以及替换版本重新挂接仍原对象/原wrapper/原this/原callback和旧序号。损坏JSON继续原忽略路径，缺失查询仍null/undefined/空数组。仅隔离内存缓存和实际模块加载夹具，无业务后端、资金或在线部署操作；主HTTP/常驻启动/浏览器字符串及其他动态边界仍待迁移。

hall的boot、game-proxy、static-proxy及新增boot-types已纳入strict。常驻runtime接实际RpcAdapter、钱包、比赛/房间缓存类型，HTTP监听器与最小热入口合同、Node请求/响应、日志、WS RawData/排队元组和关闭码均有实际类型。主HTTP内部仍未迁移，启动器使用最小入口合同并由测试对照实际导出，不借类型导入把未迁移文件计为已strict。

三个运行文件擦除类型后AST与迁移前一致。WS长度局部视图沿server socket原默认nodebuffer，保留原data与binary标记，不新增转换；原排队64条/总量限制、握手超时及关闭码/原因保持。静态代理仍原请求流、方法、path、header和响应pipe，失败只在原位置日志并返回502。启动仍按原顺序读取快照、部分玩家/分桌失败记日志后空列表、复用原缓存/订阅和listener，只有新app成功才替换，旧应用加载失败继续可用；退出仍关闭原RPC。没有重启常驻服务或新增监听器。

新增五项执行实际启动函数的VM与隔离HTTP/WS回归，覆盖快照部分读取失败/补读、原store/订阅、加载失败保旧应用、成功替换保listener及原缓存、原skip范围和SIGTERM；HTTP完整载荷/编码path/header/状态转发与一次失败响应；WS未握手时两帧按文本/二进制顺序转发及原客户端关闭原因。VM只替换RPC/进程/监听依赖与端口、移除自动main调用，非线上启动验收；另执行四服务独立启动检查。主HTTP/展示适配/浏览器字符串及共享扩展等仍待迁移。

hall的to-client及新增client-display-types已纳入strict，HTTP导入接实际导出。奖励/盲注配置元素、奖励items、原clock视图、玩家/分桌/元数据选项、房间响应的既有数字字段进入实际类型；原名字、币种、payload flag和扩展字段保持unknown。configuredList仅保原数组校验，泛型元素视图依原提供方合同，不代表验证任意JSON；interval/resting分支、时钟与头像uid局部视图不新增转换或克隆。

两个原文件擦除类型后AST与迁移前一致。原冻结奖励/盲注优先、奖励按币种/种类汇总并排序、复制玩家集合后排序、原items引用，以及JSON解析/非数组错误和fallback保持。房间payload依原解析/覆盖/nullish/Number逻辑，forceShowCard仍可保留原字符串或数值，不因类型迁移而强制Boolean；JSON null解析后的原TypeError边界也不改变。比赛钟/延迟报名继续实际原helper，未改原时间判断或状态字段。

新增四项合同/奖励排行榜输入引用/配置错误与房间转换/实际模块版本回归，确认转换后ID/时间与未转换名字/flag分离、未知扩展不当已验证对象，奖励原items和附加字段保留、玩家和冻结配置不被排序修改、错误JSON和非数组沿原报错、对象payload沿原fallback。旧模块调用和新模块读取当前clock均保原结果及输入，房间serverNow验证有限/递增且不错误要求两次Date.now相等。仅隔离展示与模块加载，无生产后端或资金操作；主HTTP、房间选择/浏览器组件和共享扩展等仍待迁移。

hall的rooms及新增room-selection-types已纳入strict。原num/truthy能力、未知配置/selector/JSON属性视图、有限宿主/百人分类映射和数值进房结果有实际类型；filter/find/host通过泛型保原行子类型和引用。holdem/routing业务依赖与HTTP的rooms/decode四处导入接真实导出；百人canonical在原提供方边界解释RoomConfig后还原原行类型，不复制状态或新增JSON验证。进房shield继续原unknown，原输入只有经过num才是数值。

两个原文件擦除类型后AST与迁移前一致。模式的空值/undefined/null字符串兼容、visibility严格身份、普通索引评分与百人索引条件、百人去重/麻将0-1兼容和宿主类型/模式/看牌数/人数选择保持；原JSON对象或字符串在各helper的不同路径、列优先级与错误边界不统一改写。进房身份/key/域名、刮刮乐共用主连接规则、延迟热依赖版本保持。十三水旧测试仅把truthy候选数组声明为unknown以接新回调输入，不改变生产规则和断言。

新增四项合同/原行引用/百人去重及普通索引/宿主payload与错误/实际模块工厂版本回归，验证未知输入不被当数字、泛型保marker、原配置不排序修改、请求重复配置映射canonical行、百人索引不匹配为空而普通索引仍按原评分回退，以及原嵌套看牌字段/麻将人数/JSON null异常/对象payload回退和61/63主连接。真实替换后旧工厂沿旧decode，新工厂读取新decode，原配置引用与载荷保持；仅隔离选择及模块加载夹具，无房间创建、生产后端或资金操作。主HTTP、浏览器状态组件与共享扩展等仍待迁移。

hall的room-status-view及新增room-status-types已纳入strict。房间原输入和牌面值保持unknown，最小React hooks/泛型元素返回、span属性/样式、listener与浏览器timer句柄和状态label字典均有实际类型；工厂仅import type，自包含toString继续可在原webpack桥中序列化，不增加React运行时依赖。

原文件擦除类型后AST与迁移前一致。多个卡片仍共用原250ms计时器，最后一个unsubscribe才清原句柄；仅room对象引用改变才重设收到时间，原Number、时差扣除/向上取秒、strict数字state配色、无效或到期提示保持。牌路径继续原严格-1牌背/零牌值/未知值隐式拼接，不因类型改成新归一化。未运行写static的安装脚本或修改原static文件，原浏览器静态桥行为另由既有测试覆盖。

新增四项合同/独立VM多卡片生命周期/引用基线和样式/坏时钟与独立牌路径回归，验证hook能力和泛型元素，双卡片只一timer、移除首个不清、最后清理后重挂新句柄，原room对象字段变化不重设时间但新引用重设，字符串state仍原配色，缺时钟/负duration/过期仍同步提示；数字-1、字符串-1和Symbol错误边界保持。仅VM/计时与实际序列化函数，非真实浏览器或线上更新；主HTTP、浏览器字符串和共享扩展等仍待迁移。

hall的create-app及新增http-types已纳入strict。Express原请求/响应/next、query/body未知字段、业务params、缓存/配置/网关/RPC/日志/错误和分桌结果有实际类型；剩余业务热依赖接实际导出，开发配置和回放模块用生产侧最小能力并由测试对照实际开发实现，避免剔除test/cache后缺类型依赖。boot热入口改接实际create-app导出。主入口将原GameRuntime在函数内部解释为同对象HallHttpRuntime，不复制缓存、钱包或连接。

擦除类型并对照上述同对象别名后AST与迁移前一致。原query覆盖Base64参数、删除来路_matchAgent后鉴权写回、比赛支付前检查/缓存列表、转桌可信owner与百人归属、公正码/策略/用户中心/历史和钱包两查询保持。JSON字段仍unknown，profile币种string或symbol的原分支区别不被归一化；历史只原symbol读取路径，实例字段/可选网关/原多实例length与hotVersion只在原使用位置解释类型，不新增业务guard或改变原错误范围。开发模式原回放分支、CORS/预检、no-store及错误code/status优先级不改。

原144项hall测试通过，新增五项合同与开发模块对照/真实代理scope及query覆盖/登录钱包独立失败/预检坏JSON和转桌输入/真实HTTP替换回归。测试覆盖伪造_matchAgent失效、坏凭证不越权、余额查询失败仍得门票数/反向失败只影响门票、原拒绝登录字段，body解析错误继续原500、非法转桌在鉴权前拒绝；实际替换保原listener/原cache及旧在途鉴权请求只一次，原旧应用也继续可用。仅隔离HTTP/内存RPC/真实模块版本，不调用生产后端或资金。hall仍有旧rel泛型兼容与共享扩展，浏览器字符串脚本及其他服务动态边界仍待迁移。

game-server的core/room-pool及新增room-pool-types已纳入strict。房间/模板/游戏工厂与容量能力、registry最小边界、索引/范围/预留Promise Map、Redis未知回执和列表汇总有实际类型；handler导入接实际导出。原GameRuntime只在工厂内部解释同一对象，刚由原game工厂创建的track入口补完整房间视图；RoomConfig仍有旧共享扩展，容量函数使用已迁移RoomLifecycle能力，不假装检查全部游戏状态。

两运行文件擦除类型并对照同对象runtime别名后AST与迁移前一致。原分区验证、Lua高水位/旧槽预留、128个索引范围、单在途任务及finally删除、创建/重复身份拒绝和剩余寿命保持；未知agent/index沿原Number与容量key helper处理，不新转换或校验。原满房比例扩容/单组失败日志隔离、排空不扩容、原已用索引和常驻房间引用不变，不增加异常牌局恢复或资金重放。

原18项房间池/真实Redis目录/热更新回收测试通过，新增四项合同/真实模块替换期间旧预留/失败释放与明确重试/分区及无效index回归。确认新旧版本只一次Lua且共享原挂起任务，完成后清pending、沿原table且已删除身份不复用；无效回执不推进范围、不造桌、不自动重试，下次明确prepare才发请求，已确认未用范围继续复用。活动池改变分区被拒且保原state/寿命/进度。仅隔离房间工厂、Redis回执和模块加载夹具，无生产后端/玩家/资金操作；其他游戏服编排及共享扩展仍待迁移。

game-server的core/hundred-lobby及新增hundred-lobby-types已纳入strict。公开table局部视图、未知snapshot字段、原轮盘路单投影、游戏/config/rules预览能力、代理/玩法选择和数值大厅卡片返回均有实际类型；包桌bg/dealer/hostUid继续原unknown。handler导入接实际导出。table/runtime只在原注入边界解释同一对象，配置与规则方法保原this；原RoomConfig与路由的共享扩展边界仍在，不把类型视图称为任意JSON验证。

两运行文件擦除类型并对照同对象别名后AST与迁移前一致。PUBLIC_FIELDS仍只读原公开snapshot，倒计时/有限状态、轮盘结果到组合ID的复制、包桌设置/默认优先级不变；不从raw hand补未公开牌。纯配置预览仍只调用原规则/初始路单，不创建房间、洗牌或登记访客，代理和canonical活动房间的原规则保持。

原10项百人公开卡片/真实HTTP/跨版本查询回归通过，新增四项合同与VIP未知值/拒读私有getter和路单引用/配置预览与代理隔离/真实模块版本只读回归。确认公开数值与原始包桌值分离，私有deck/wallet getter完全不读、路单源对象与数组不改，其他代理不采纳本代理活动桌；真实替换读原table/快照但不登记session、改变截止时间或私有状态。仅隔离预览与模块加载，无生产后端/玩家/资金操作；其他游戏服编排和共享扩展仍待迁移。

game-server的session-control和新增session-control-types，以及shared/session-revocation-listener与新增session-revocation-types已纳入strict。原socket/session、账号fence/队列/挂起登录/WeakMap、身份字段unknown、hooks/runtime和实际分布式会话store能力有实际类型；handler导入接实际导出。泛型serialize/withSession保业务结果，lease保原布尔/数字flag，不把它统一转Boolean。原runtime只同对象解释；existing长度条件的false短路值只作原字段读取视图，不新增转换。

三个运行文件擦除类型并对照同对象别名后AST与迁移前一致。主连接/辅助配对、旧登录fence、先撤销整个旧组再等待清理、wallet.deliver后的断连、原begin任务去重/finally、当前业务handler的常驻撤销订阅、续期allSettled和原错误优先级保持。未知事件/身份与错误字段只原读取，不新增鉴权规则、重复claim或资金操作。

原23项会话互斥/主副配对/跨实例/原带入和回收回归通过，新增四项合同泛型结果/真实替换期间清理队列/混合续期失败/旧释放与scoped work回归。确认旧cleanup等待时新版本继续原账号队列，peer先撤销但断连仍等原deliver；续期一项返回0、另一项抛错仍撤销失效会话并保原错误；旧会话释放不清新租约。新夹具补齐实际handler原本必设的loginId，旧测试仅给其专用kicks计数器局部视图，不在生产socket添加测试字段。只隔离registry、内存协调和模块加载，无生产后端/资金操作；其他游戏服编排及共享扩展仍待迁移。

game-server的boot、hot和新增boot-types，以及shared/resident-tick、finance-policy已纳入strict。原HTTP/WS事件、热入口最小合同、实际RPC/钱包/registry、实例lease/timer/指标、常驻任务Promise和unknown错误有实际类型；调度器内部暂按原最小能力由测试对照createHandler，不将未迁移handler当作已strict。现金配置生成保调用者字段类型，验证仍原provider/数组/完整room_types规则。

四个运行文件擦除类型后AST与迁移前一致。FaultOptions声明补充原日志函数已支持的null会话/房间，不用非空断言伪装查找成功；诊断读取继续原行为。原lease续期防并发/流量拒绝/致命日志退出，原HTTP/WS listener、只有成功load才交换handler、配置失败保留旧值、慢tick共用一个Promise且下次读当前handler、退出清timer/lease/RPC和watch队列/150ms保持。原tick测试只对刻意抛出的Error补局部视图，所有原断言保留。

原15项热加载/常驻tick回归通过，新增四项执行实际main的VM与隔离HTTP/WS测试，覆盖初始配置读取失败但按原后续load成功、同registry和配置更新、坏handler保旧应用、旧消息与旧tick跨替换完成且后续取新handler；lease失效仍HTTP503/WS1013，续期失败保原fatal错误；带gameTable的tick故障不扩大为全局、无table的故障沿原fatal标记，SIGTERM清原timers/关闭RPC。VM只替换RPC/进程/租约/计时依赖及端口，另执行实际四服务隔离启动，无线上玩家/资金操作；主handler/比赛/智能投注及共享扩展仍待迁移。

game-server的core/smart-bet及新增smart-bet-types已纳入strict。原请求字段保持unknown，任务/控制/执行attempt/投影、task/pending/retired Map、writeTask、最小registry/游戏/记录hook和存储动作回执有实际类型；handler导入接实际导出，placeBet合同接实际HundredGame入口。投影保任务字段的具体类型及未知扩展，远端列表在原Array.isArray后解释提供方任务，不将合同冒充任意JSON验证。runtime/table在原注入边界解释同一对象，业务ctx继续送原下注函数。

两运行文件擦除类型并对照同对象runtime/table别名后AST与迁移前一致。原存储回执/config/version匹配、先登记attempt再原下注一次、受理后pending、结算通知累加/重复不计、停止等待已受理结算、控制失败暂停新注/不重放金额、一小时终态内存清理和hook去重不变。ES写入和查询不成为正常任务推进的前置条件，未新增智能投注注单或资金调用。原仅测试hook安装的空game改为断言查找不得发生，生产工厂合同不放宽。

原21项真实统一资金/跨实例控制/失去回执/ES失败仍推进/终态清理/回收测试通过；新增四项合同/非法输入无写入下注/真实模块替换期间旧save与新pending/停止等待和重复结算回归。确认任务创建不扣款，非法参数不造任务或持久化；新旧控制器共用原writeTask，旧回执不清更新队列或退役仍有执行责任的新状态；受理后stop仍保pending直到原结算，重复回调只执行原报告hook而不重复任务计数。仅隔离工厂/存储回执/模块版本夹具，无生产后端/玩家/资金操作；比赛/主handler及共享扩展等仍待迁移。

game-server的core/tournament及新增tournament-types已纳入strict。原match/config/roster、成员/牌桌/clock、分布式placement/checkpoint、迁桌/最终奖励/墓碑Map和registry能力有实际类型；七个业务热导入及handler接实际导出。开发密钥/支付保生产侧最小合同并由测试对照开发模块，支付IO只声明原调用的可选room身份，不把其临时对象当完整比赛桌。原GameRuntime仅在内部解释同一对象，原game/tableIo通用入口只在调用边界取比赛提供方视图。

两运行文件擦除类型并对照同对象runtime别名后AST与迁移前一致。已签名JSON仍按原action的字段视图使用，原数字/数组/盲注等检查不替换为类型验证。暂停/自动暂停/late/reentry、初始名单先检验后建桌、合桌与原座位、两阶段检查点和控制fence、释放后才通知迁桌、最终奖励确认及比赛积分无现金带出、异常作废墓碑与迟到start防护保持。分布式clock中的原占位活动桌仍只为阻止独立推进，不新增假牌桌状态或运行时字段。

原23项比赛流程/暂停/带入隔离/真实模块回收测试通过，新增四项合同与开发能力对照/故障作废后迟到开桌/实际模块替换的prepare-commit-release/非法初始名单和旧控制序号回归。确认原match/table/clock和墓碑引用跨版本保持，故障快照继续拒绝，作废清桌后不因旧请求重建；检查点commit保原桌且不发迁桌通知，release重发仍一次；旧控制请求不改clock或多建桌。仅隔离比赛/实际模块与原签名，无生产后端/玩家/资金操作；主handler、共享扩展及浏览器字符串等仍待迁移。

game-server主create-handler中的onMessage排队、onClose任务编排已实际移入原session-control的strict工厂createRequestDispatcher，新增request-dispatch-types纳入strict。原raw输入/最小runtime钱包与协调能力、socket状态、帧上限与三个原消息号有实际类型；工厂通过原sessions/业务处理与cleanup回调连接，原owner和Promise不复制。主入口保留两个hoisted薄委派，原早期close hook仍可引用它，工厂只在原初始化点构建，不引入TDZ或新模块归属。

两算法擦除类型后AST与原来一致，其余handler与原session-control代码AST另行对照保持。Buffer.from只补原输入视图，不新增归一化；64条连接队列、256个实例资金请求、心跳和原刮刮乐票务豁免、wallet/session协调顺序、同步与异步成功失败计数释放、非登录动作集合与原单closeTask、本地断线先等已受理任务保持。主处理器的解析/路由/结算仍未整体strict，不能把本批称为整个主入口已迁移。

原41项消息限流/实际会话/热更新回收回归通过；新增四项合同raw引用和豁免/实际工厂替换满队列/原closeTask与cleanup/同步失败回归。确认旧请求共用原计数，新版本不能绕过已满256容量，heartbeat仍可处理；新close返回旧Promise且等待旧动作后只运行旧cleanup，关闭后不接受新业务；wallet和协调同步错误不泄漏计数且保原错误。原测试仅把socket/uid元组标as const，薄包装泛型保实际socket扩展，不放宽生产能力。仅隔离队列/工厂模块夹具，无生产后端/资金操作；主handler其余部分和共享扩展仍待迁移。

game-server主create-handler的finishPendingJoin/finishPendingLeave、sendLeaveResult/rejectSeatedExit、leaveTable和closeSession六函数已实际移入原session-control中的strict工厂createRoomDeparture，新增room-departure-types纳入strict。等待Promise/WeakMap、session离桌ledger、钱包未知回执、最小桌身份和实际游戏hooks有类型；主入口保留hoisted薄委派和原初始化位置/状态Map，通过原ctx/leaveHundred/pushPoint/persist等回调连接，不新建可回收模块归属。

六算法擦除类型后AST与原来一致，其余handler和已有session代码也对照保持。原task身份相等才清引用，原leaveTaskStatus记录settled；原离桌先调用beforeLeave/afterRound，再分离/更新租约/取现金数，之后依detached/credited/persisted状态推进，只保原operation对象，不新增自动资金重放。slots/比赛101不走普通带出，原应答/清roomLeave/断线drop后release顺序不改，失败join断线继续原日志和后续清理。

原52项实际进出房/限流/会话回归通过；新增四项旧等待不清新任务/实际替换在途credit/已入账但持久化失败的明确重试/失败join断线和拒绝在座退出回归。确认新控制器等待原leaveTask/同ledger，同一带出只一次credit与onLeave，持久化失败后保已入账进度，明确重试不重复入账；比赛和slots不现金带出，原错误保留，断线不因旧join失败残留registry。仅隔离ledger/等待任务/实际模块夹具，无生产后端或资金操作；主handler其余解析/路由/到期清理及共享扩展仍待迁移。

game-server主create-handler的expireRoom已实际移入原room-lifecycle中的strict工厂createRoomExpiry，新增room-expiry-types纳入strict。原closure/payout/session、房间待清引用、钱包未知回执、实际生命周期/统计helper、带入释放和日志能力有具体类型；主入口保留hoisted薄委派与原初始化点，原closureTask/ledger不复制，也不增加可回收模块归属。

原算法擦除类型后AST一致，其余handler及已有room-lifecycle另行对照保持。原playing阶段不清理、已在途则返回原Promise、过滤原房间/代理/游戏会话并冻结，依原payout的credited/persisted逐项推进；带入只releaseCarry、离线账户原load和钱包credit/回退、操作同对象及统计记录顺序不改。只有原款项记录全部完成才清table引用，registry删除仍须原对象相等，不删除后来替换的房间；失败日志/closureTask清理保原范围，不新增异常牌局恢复或资金重放。

原24项房间寿命/真实带出/热更新回收测试通过，新增四项合同/实际替换在途带出/持久化失败原进度和替换房间保护/带入离线及拒绝回归。确认机器人不生成payout、其他代理session不被冻结；替换只一次credit且等待完成前不清数据；失败保credited但未persisted，下一明确清理沿原closedAt/ledger、不重复入账；旧清理成功也不删除registry新对象，入账被拒不持久化/不通知回收。仅隔离payout/内存账户/实际模块夹具，无生产后端或资金操作；主handler其余解析/路由及共享扩展仍待迁移。

game-server主create-handler中的send/tableIo/pushPoint/sendWalletPoint已实际移入原hundred-subscriptions的strict工厂createRoomTransport，新增room-transport-types纳入strict。原socket/session/table、unknown载荷、registry/公正码延迟/备注投影和最小seatView能力有具体类型；主入口保hoisted薄委派、原初始化点和原模块归属，subscriptions导入接实际导出并补其既有roomIndex投影。seatView内部仍未迁移，最小调用合同不代表其已strict。

四算法擦除类型后AST与原来一致，其余handler和已有subscriptions代码另行对照保持。原hydrating状态消息豁免、同代理/房间/有效会话过滤、百人选中房间的单房推送与面板customData、德州3426仅在座用户、9212原数字余额及备注/座位投影不改。钱包deliver后再公正码延迟，原编码帧保留；延迟时session或table身份变化则原路径丢弃旧帧。调用方仍持有原会话/桌对象，不修改原座位、牌局或载荷。

原22项实际座位视角/百人订阅/主入口回归通过，新增四项合同与hydrating/备注/宿主配置投影、广播与私有选项范围、百人面板contexts和余额、真实模块版本的延迟发送归属回归。确认其他代理/房间/失效连接不收广播，旁观者不收私有操作，selected与旁面板保各自customData且不修改原contexts，旧编码帧跨版本沿原内容；会话重绑或房间替换后不再送旧帧。仅隔离网络帧/注册表/实际模块夹具，无生产后端/玩家/资金操作；主解析/路由、seatView内部及共享扩展仍待迁移。

game-server原seat-view及新增seat-view-types已纳入strict，handler热导入与room-transport改用真实模块导出。原桌成员、手牌参与者、容量及连接seatView有最小具体类型，消息号为number，消息体/未解释字段与投影结果保持unknown；调用方只在原协议使用点解释字段，不承诺所有消息同一种响应形状。原table/session仅同对象视图，保留共享RoomState兼容入口，不称共享扩展字段已逐项验证。

擦除类型、还原同对象别名后，seat-view的原算法、其余handler与发送工厂AST保持。原五种普通游戏座位旋转、Blackjack底椅/displaySeat、赌场9212余额、2206保存连接offset、5003反向入座坐标、手中稳定和代理/游戏/房间key不改；仅复制原协议消息层级，原真实座位、牌数组及已经遮蔽的私牌不改。数字字符串、越界/负数/小数/NaN坐标沿原逻辑处理，不因补类型新增强制转换。

原61项视角/Blackjack/Sgay/模块回收/发送回归及新增四项合同与五游戏输入边界、连接offset归属/代理切换、赌场余额和真实模块替换回归通过。旧版本和新版本读取原session offset，消息副本不改变牌数组引用或真实座位；原测试仅在直接调用处解释实际协议响应，不放宽生产unknown返回。仅使用隔离桌/消息/实际热模块夹具，主handler解析/路由及共享扩展仍待迁移。

game-server主create-handler的ensureTable/registeredHundredGame/hundredTable已实际移入原room-pool的strict工厂createRoomAccess，新增room-access-types纳入strict。房间数字身份、unknown百人请求字段、registry/原pool及真实路由/资金配置导出有具体类型；RoomRouteRequest补原调用已有的gameId扩展，路由仍不解释该字段。主入口保hoisted薄委派与原模块归属，工厂使用原runtime/registry/pool，不复制状态或改变分配进度。

三算法及其余handler/原pool擦除类型、还原原runtime引用后AST保持。原桌主检查、配置fallback/失效状态/roomIndex约束、已分配ID不重建、prod无配置拒绝、客户端不能创建比赛桌和多实例普通桌不由客户端创建的规则不改；已注册桌继续按原路径取回。百人默认玩法、62玩法0/1兼容、同代理唯一玩法、已有活动桌优先及不同代理隔离沿原实现。局部cfg/配置/桌视图不冒充外部数据校验，dev缺配置仍将findConfig返回的原null传给游戏，不新增null转undefined或默认对象。

原31项真实房间分配/目录/百人代理/主入口回归与新增四项合同和归属/资金维护拒绝、旧ID/配置/比赛限制、百人默认及已有桌选择、真实模块替换回归通过。旧/新版本共用同registry和pool进度；删除旧桌后两版本均拒绝重建旧ID。新增测试初次运行有两处夹具预期不符：资金路由按真实room_type而非finance_level匹配，findConfig缺配置返回null；已修正夹具及预期，未改业务逻辑。主JSON/二进制消息编排和共享扩展仍待迁移。

game-server主create-handler的internalRoomPool已实际移入原room-pool的strict工厂createRoomQuery，新增room-query-types纳入strict。原JSON socket、鉴权/资料、当前会话/房间、原分配器/带入查询和智能投注/资料面板/用户历史/公正码实际导出有类型；请求各字段和未验证错误status/message保持unknown。runtime仅解释同一个常驻owner，原registry/资金/分配进度不复制，主入口保hoisted薄委派，不新增业务模块归属。

擦除类型、还原rawRuntime别名和指向同一hundred-lobby的相对路径后，原查询算法及其余handler/原pool AST保持。原登录凭证与可信资料代理、当前房间/有效会话/非百人辅助连接资料权限、带入房间复用及不匹配拒绝、排空/配置/资金维护保护、prepareIndices后再分配不改。生产公正码仍以原权威读取为准，不能用本地结果覆盖缺失的权威记录；dev钱包与用户历史查询仍仅在dev可用。未知roomIndex原值进入原分配器，不新增归一化或重试。

原35项分配/多实例/百人代理/主入口相关回归及新增四项合同与鉴权/当前房间权限、原带入复用/配置排空/错误边界、生产公正码权限及dev查询验证、真实工厂替换等待请求和真实惰性导入回归通过。旧等待沿原分配器完成，新查询采用新工厂；原会话、桌和注册表保持。新增公正码夹具初次使用已过期时间，按原清理规则被移除，已改为当前时间，未修改生产保留期限或清理逻辑。主二进制登录/业务消息、tick编排及共享扩展仍待迁移。

game-server主create-handler的tick已实际移入原room-lifecycle的strict工厂createRoomTick，新增room-tick-types纳入strict。原桌/会话、现金batch及续租Promise、离桌ledger/WeakMap、实际游戏tick/afterRound钩子、公正码/钱包/面板/智能投注/比赛及报告辅助有类型；异步错误保持unknown，tick返回明确的allSettled结果。主入口保hoisted薄委派与原模块归属，runtime/registry/任务引用仍归原常驻owner，不复制状态。

擦除类型并还原同对象引用后，原tick算法、其余handler和已有lifecycle AST保持。全局比赛/报告/智能投注刷新及一次续租、authoritative批次去重、逐桌钱包事务、旧离桌尾任务只观察一次、当前桌对象复核、guard/afterRound/到期清理顺序不改。生产公正码及报告积压分支、已有手牌继续推进、排空和已作废比赛跳过沿原处理；未知错误不新增资金或游戏重放。

原51项异步推进顺序/房间到期/暂停/限流回归及新增五项合同与真实工厂替换共用批次/续租、旧离桌tail不阻塞tick、智能任务/异步引擎结束后新房间保护、生产暂停/准入/排空顺序、异常关联及原权威拒绝回归通过。旧完成回调只有任务引用相等才清理，替换新任务后不误清；新旧工厂仍使用原注册表。新增夹具初次在工厂创建后才替换其已捕获的finishPendingLeave依赖，已改为注入后创建工厂，不改生产逻辑；测试钱包run显式await保留真实泛型结果。主二进制登录/业务消息及共享扩展仍待迁移。

game-server主create-handler的ROOM_LOGIN分支已实际移入原session-control的strict工厂createRoomLogin，新增room-login-types纳入strict。登录请求与资料各字段保持unknown，实际begin/identity/beginAttempt/accept、钱包load及房间路由合同有类型；新建会话的数字身份、钱包、资料和UUID明确约束。原callback对session的赋值仅在立即返回的登录分支内使用，迁为每次login调用自己的局部变量，保留原对象和异步操作顺序；不新建模块归属，不替换常驻会话Map/控制状态。

擦除类型并还原runtime引用后，原登录分支/回调及其余handler/已有session-control AST保持。重复1105不重置已鉴权会话，原token/登录attempt/资料/钱包/房间归属/最后accept顺序不改；百人辅助连接不增加primary attempt、原百人归属与目录普通桌存在校验、已建比赛桌例外仍沿原实现。姓名/ID/币种按原String/Number/Boolean规则处理，原icon空值优先级保留；资料currency即使是字符串也不新增解析，仍按原symbol或CNY规则。类型视图不代替外部数据验证。

原56项会话/限流/主入口回归与新增四项合同和真实资料投影/重复登录、非法身份与token/钱包失败不踢旧会话、目录及比赛/百人辅助归属、真实工厂替换与迟到鉴权/关闭保护回归通过。新旧工厂共用原loginTask、sessionControl和序号，较早但较晚完成的鉴权不能覆盖较新会话；关闭socket不发新登录成功应答。新增测试仅隔离身份/钱包load及实际控制器/模块夹具，未访问业务后端；主消息解析/业务路由及共享扩展仍待迁移。

game-server主create-handler的processMessage解析与准入前段已实际移入原session-control的strict工厂createMessageProcessor，新增message-processing-types纳入strict，codec热导入接实际导出。原data/JSON内容为unknown，解码器沿实际WireValue合同，socket/最小会话/登录与进房Promise和处理回调有类型。主入口保hoisted薄委派，剩余业务方法接unknown载荷并在原使用点解释BusinessMessagePayload；其字段保持unknown，兼容旧PlayerSession视图，不称整段业务已strict或输入已逐项验证。

解析准入前段及原业务分支、其余handler和已有session-control擦除类型后AST保持。原首字节分流、JSON 1MiB上限与room-pool 8KiB限制、错误JSON/解码失败处理、向codec传原data、日志及会话验证/心跳/登录优先级不改。JSON内部调用仍沿原处理器执行；未把primitive载荷归一化为空对象。登录Promise完成后重读registry，带入/进房等待后仍核对原session及socket，保原currentSession闭包并供业务继续核对；不复制/替换常驻Map，不新增模块归属。

原48项codec/会话/限流/排队与新增四项合同和JSON大小/解析边界、二进制验证/心跳/登录分流、登录重读与带入/进房各类失效、真实工厂替换与旧业务闭包回归通过。确认未建会话时仍按原路径verify(null)，join请求不等待自身进房任务；新版本采用新业务回调，旧请求仍调用原闭包，重新绑定后旧currentSession为false。新增测试仅隔离数据/会话Map/等待任务与实际模块，不访问业务后端；主业务路由与共享扩展仍待迁移。

game-server主create-handler的百人/多台业务前段与leaveHundred已实际移入原hundred-subscriptions的strict工厂createHundredRouting，新增hundred-routing-types纳入strict。原选中房间、contexts/成员集合、最小桌/会话、unknown请求字段与游戏发现/快照/投注/消息hooks有类型；legacy会话userId仍允许缺省，不新增非空承诺。主入口保hoisted薄委派，剩余普通房间业务继续从原unknown载荷解释字段，不复制原session/registry/订阅Map，不新增热模块归属。

百人分支及退出算法、剩余房间业务、其余handler和已有subscriptions擦除类型并还原runtime引用后AST保持。原请求所属百人代理校验、发现与注册/撤销返回顺序、各customData上下文、未订阅/错误类型/其他代理目标拒绝、slots启用配置检查与原faceValue透传不改。选中房间与跨房订阅仍独立；历史/投注继续检查原成员范围，ENTER的hydrating时机及退出保持主游戏的规则不变，退出对游戏通知仍不新增await。

原24项真实百人订阅/代理路由/主入口及新增四项合同与注册上下文、跨房投注和slots配置、历史成员/ENTER与退出、真实模块替换与owner等待回归通过。旧/新版本共享原contexts Map及Set，等待owner结束的旧请求仍调用原下游业务闭包，新请求用新回调；源载荷不因补customData被修改，已选择的主游戏/房间不被跨游戏订阅替换。新增测试仅隔离会话/原订阅控制器/游戏能力及实际模块夹具，未访问生产后端或资金；普通房间进出/消息分发及共享扩展仍待迁移。

game-server主create-handler的LOGIN_ROOM/SEND_JOIN_ROOM及已离房SEND_LEVEL_OUT分支已实际移入原session-control的strict工厂createRoomEntry，新增room-entry-types纳入strict。原最小桌/会话、进房与离桌Promise/ledger、实际游戏hooks/资金准入/租约/生命周期与公正码辅助有类型，请求字段及错误保持unknown。主入口保hoisted薄委派，其余fair展示和已在房业务分发保留原分支，常驻session/桌/任务引用不复制，不增加模块归属。

进房/离房应答分支及其余fair/table分支、handler和已有session-control擦除类型后AST保持。原promote/等待旧join/在座切桌拒绝/找桌/资金准入/afterRound/到期/等待带出/离旧桌/入新桌/租约更新/公正码与持久化顺序不改。比赛与赌场21点仍沿原现金准入例外；租约丢失仍标superseded/发踢出后关闭，不继续余额持久化。原roomJoinTask相等才清理，已离房请求按原tail/ledger/直接应答分支处理，不新增自动资金重放。

原52项主入口/退出策略/限流/到期与新增四项合同和进房转换顺序、资金拒绝/缺桌/到期及租约丢失、客户端就绪等待与已离房应答、真实工厂替换等待旧join及新任务保护回归通过。旧等待不清后来替换的roomJoinTask，新请求失效后不再执行进房，旧操作仍只一次onJoin与persist；原会话/目标桌对象保持。新增测试仅隔离桌/会话/资金检查与实际模块夹具，不访问业务后端或资金；在房消息分发/实际退出调度、展示及共享扩展仍待迁移。

game-server主create-handler的processTableMessage已实际移入原session-control的strict工厂createTableMessages，新增table-message-types纳入strict。原最小桌/会话、unknown请求字段/错误/动作结果、真实玩家面板/座位请求/游戏钩子与资金/生命周期辅助有类型；上下文在原提供方处同对象解释为兼容RoomState，成员uid仍允许缺省，不宣称完整桌字段已验证。主入口保hoisted薄委派，不复制常驻表/会话或新增模块归属。

原消息算法及其余handler/已有session-control擦除类型后AST保持。缺桌/离房/比赛故障/公正码待写/资金guard的原分支、退出不走资金guard、面板私有应答与道具广播、afterRound后会话核对/到期/退出调度顺序不改。原反向座位请求只改网络副本，实际游戏onMessage之后仍沿原afterRound、到期、扩桌与point/persist或slots wallet通知分支，不额外重放资金或游戏动作。

原52项主入口/玩家面板/座位动作与视角/退出策略和新增五项合同及暂停/guard与退出豁免、面板应答/礼物广播、真实反向坐标/动作次序/余额分支、等待失效/原错误传播、真实工厂替换保旧游戏钩子回归通过。新版本使用新钩子，旧请求继续持有原游戏与桌/会话，不把输入载荷归一化成新对象，原备注请求引用和牌桌身份保持。新增测试仅隔离桌/会话/能力和真实seat-view/模块夹具，无业务后端或资金访问；主展示/启动glue及共享扩展仍待迁移。

game-server主create-handler的验牌展示、开发牌局详情及HTTP薄入口已实际移入原game-history的strict工厂createHandlerDisplay，新增handler-display-types及原cache/game-server/http纳入strict。四个历史引擎热导入接实际导出，历史结果为实际引擎返回联合；原候选桌/unknown展示请求、IncomingMessage/ServerResponse及开发鉴权最小能力有类型。开发HTTP实现依赖生产侧最小合同，生产类型不静态依赖被剔除的cache。ctxOf补socket/unknown body与原GameContext视图，不改变body原值或bound send。

展示/历史算法及其余handler、已有game-history和开发HTTP擦除类型并还原同对象别名后AST保持。HTTP薄入口沿原localHttp可用时调用/否则false，原候选房间必须唯一、roomType筛选/closing/authenticated/public proof权限、详情fallback不改。开发历史仍按zjh/sgay/mahjong先找到桌即返回，即使结果null也不换提供方；原无身份德州列表fallback及prod拒绝开发详情保持。原HTTP GET路径/token/可信代理、no-store和catch返回404不改，未新增网络或资金行为。

原36项验牌/历史/主入口与新增四项合同和代理/歧义房间/私牌可见范围、开发引擎优先级及prod限制、真实隔离HTTP鉴权/可信代理/旧fallback/错误回执、真实工厂替换保旧业务和HTTP提供方回归通过。旧入口仍采用原依赖，同原runtime/牌桌和原请求引用，无新模块归属或常驻owner复制。测试最小FairTable与旧RoomState只同对象解释，不放宽生产成员类型。新增HTTP测试只访问隔离回环端口；主初始化/catalog动态边界与共享扩展仍待迁移。

game-server主create-handler的catalog热导入改为实际导出，gameOf接收unknown并返回实际CatalogEntry|null，目录补原可选roomPolicy及跨房快照/投注能力。原房间接管循环已移入同一catalog的strict导出adoptGameRooms，新增catalog-adoption-types纳入strict；原table/配置/座位策略和实际面板/统计能力有类型。运行循环及其余handler/已有catalog擦除类型后AST保持，初始化顺序和原模块归属不改。

各服务的专用能力在原提供方处保留明确视图：pool创建的具体桌、比赛德州钩子、百人退出缺省send上下文及智能投注同步接单，不能因为总目录返回联合就声称所有玩法均有同样私有方法。智能投注仍按原placeBet同步返回true且成功回执判断接单，不引入await或改资金顺序。原固定条目列表/Number(roomType)查找/21个默认游戏及19/101共用实例不变。

原70项目录/真实热替换/切桌/三公/异步资金回滚回归与新增四项合同和真实slots配置/座位策略刷新、能力声明、失败顺序与比赛模式例外、真实catalog替换保原手牌/成员/统计/时钟回归通过。原底层游戏对象不替换，slot配置和座位策略按原路径刷新，德州普通桌模式修正保留；接管失败仍抛原错误，未继续后续桌。旧测试的局部钩子注入补具体能力视图，刻意缺省IO使用原fixtureGameContext；不放宽生产游戏合同或移除断言。主初始化其余动态导入、resident能力及共享扩展仍待迁移，未称整个create-handler strict。

game-server主create-handler的百人归属缓存/唯一玩法检查/拓扑初始化已移入原shared/game-server-routing的strict导出initializeHandlerRouting，会话协调器升级已移入原game-session-store的strict导出upgradeGameSessionStore，新增session-upgrade-types及原开发session-coordination纳入strict。原Map/节点/拓扑、旧协调器/内存后端/主辅会话及实际新store能力有类型；RPC刷新/路由/消息/钱包工厂热导入接实际导出，旧RPC/财务facade在原提供方处保留最小视图，钱包仍用Object.defineProperties更新原对象。

原初始化/升级/开发接管算法及其余handler、已有routing/store擦除类型并还原runtime/metaUrl引用后AST保持。原百人缓存fresh策略、重复代理/玩法拒绝、在线拓扑禁止变更、等待发现后读取当前Map字段不改。bus存在时才升级、原实例ID/后端复用、dev私有旧store的惰性导入路径/版本、先接管再close旧store、close完成后才发布新store、同版本不重复升级仍沿原实现；不新增配置归一化、资金重放或失败恢复。

原78项实际会话/百人代理/主入口/资金回滚与新增四项缓存/拓扑/唯一玩法、旧close等待及后端复用、真实主辅会话接管、接管失败不发布及生产方法拒绝本地fallback回归通过。新夹具按原协议先updateRoom再建立辅助连接，生产缺Redis按原方法入口拒绝，不改其初始化时点；失败前旧store引用保持且不先关闭。实际接管只改原会话协调字段，不替换会话/桌或余额；仅隔离内存后端/对象和提供方夹具，无业务后端/资金访问。主常驻能力总体合同及共享扩展仍待迁移，未称整个create-handler strict。

game-server主create-handler整文件及新增handler-runtime-types已纳入strict。主工厂对原rawRuntime建立同对象最小能力视图，明确registry/wallet/rpc/bus/log与配置，不新增依赖初始化或运行校验；原socket的发送能力只在网络提供方处解释，传输器仍要求完整send能力。主工厂无any参数、显式any、推断any局部变量或函数返回；GameRegistry/RoomState及共享兼容扩展仍有动态字段，不能据此称全部数据链已严格验证。

热导入、游戏目录和原query/upgrade版本合同明确允许原已支持的undefined：保原String(version||0)/默认导入版本及依赖版本保持逻辑，不给主工厂新增默认配置。麻将meld候选、听牌图、胡牌claims与结果数组补上具体元素类型，使根兼容检查下原9个any参数也归零；机器人决策、转账/结算顺序和牌数组均不改变。主工厂/热导入/目录/版本合同/麻将八文件擦除类型并还原rawRuntime别名后AST保持。

原67项主入口/会话/麻将规则、异步窗口和混合机器人对局及新增四项合同与省略版本启动、真实热导入依赖版本保持、真实主工厂替换保钱包/注册表/连接/手牌和默认游戏、保存分数失败的原双日志及不重试回归通过。新日志夹具初次误读房间字段位置，已按原错误日志player及独立room详情日志分别断言，不改生产日志。新增测试仅隔离内存RPC/钱包/房间及真实加载器，无生产玩家或资金访问；其他服务、测试及共享动态状态/兼容扩展仍待迁移。

shared/types中的GameRegistry已去除任意any索引，sessions键改为原实际object，原房间池owner字段roomPoolState明确为PoolState；GameSocket去除ExtensionFields，Logger接收unknown参数，RedisCommands.eval结果保持unknown待调用方解释。四接口自身无显式any/any参数，原泛型bind继续返回具体session及其附加字段，不把房间/玩家状态的兼容扩展一起称为已完成迁移。

shared/types擦除类型后和原registry运行AST保持，未增加对象验证/复制或行为变更。原52项注册表/房间身份安全/分配/路由/权威资金回归及新增两项合同与非法键/未声明扩展/unknown日志和eval边界、真实captureGameState对象引用/权限撤销保持/完成后不重放回滚验证通过。旧历史测试assert.fail现在显式显示unknown消息；旧资金撤销测试只对已知socket声明ControlSocket视图，不放宽生产注册表。

会话Map和roomManager仍是原对象，临时替换桌与新增会话在失败事务中按原机制回滚，原桌/成员/会话引用恢复；socket不被遍历或恢复，superseded与已撤销鉴权仍保留。这里验证原资金事务内部快照，不新增故障牌局恢复或从日志重放资金。共享ExtensionFields/配置/RoomState/PlayerSession内部字段以及测试/脚本仍有动态边界，未称全仓已无any。

shared/types中的RoomConfig/GameDefinition/RoomPoolSelection/PlayerCredentials已从ExtensionFields改为Record<string,unknown>，RoomConfig对象payload中的附加字段也保持unknown，GameDefinition明确原confRoomType为string|number。TableOwnerConfig补原unknown扩展合同；hundredMode读取兼容cfg时只解释原RoomState视图，不改取值、Number或空值优先级。三个文件擦除类型后AST保持，不新增校验、归一化或配置复制。

原91项普通/百人机器人、牛牛协议、房间暂停、包桌权限和庄家权威资金回归及新增三项合同与未知配置/选房/凭证字段、真实GameBase/Zjh配置引用和原字符串payload优先级、百人模式fallback/规范行身份回归通过。原始robot_behavior仍unknown，不宣称字符串或任意JSON已验证；旧机器人测试只在自己建立的策略对象处解释Record<string,unknown>，庄家资金测试只解释其真实bankerAreas能力，不放宽生产类型或减少断言。

编译器分别验证这四接口的字符串索引为unknown，无显式any；此前扩展来自继承，显式any处数可能保持不变，不以统计未下降推断迁移无效。实际GameBase仍持原配置引用，Zjh仍按原代码只解析字符串payload、保原外层覆盖优先级，百人规范选择仍返回原配置行。ServiceConfig/RoomState/PlayerSession及其他共享动态边界继续待迁移，不称全部玩家/房间状态已严格验证。

shared/types中的ServiceConfig已从ExtensionFields改为Record<string,unknown>，补原client_web_port/workers、data-center地址别名/token/timeout、lottery实际端点配置、日志及管理/比赛/人数控制字段。原端口/地址保明确配置类型，未验证的worker数量、deadline和管理/比赛控制值保持unknown，继续由原消费者解释；已加载JSON不因补类型就被视为逐项验证。ServiceConfig索引由编译器确认为unknown，本接口无any，擦除类型后AST保持。

原20项四服务配置/实际部署健康CLI/lottery与data-center gRPC及新增两项合同与未知字段/明确端点、原JSON快照控制值/代理节点/独立副本回归通过。loadServiceConfig仍只执行原顶层容器检查，字符串worker/timeout与其他unknown控制值不在加载时自动改数值；写入代理仍由原lottery映射选择，缺失映射继续抛原错，不自动选另一节点。原生产finance全覆盖验证保持，源配置/默认端口/PM2/Docker拓扑未改。

本批仅类型及隔离配置/解析测试，无业务后端或资金操作；RoomState/PlayerSession及其他共享状态、测试/脚本动态字段仍待迁移，不称已完成所有共享类型收紧。

shared/types中的GameSession与PlayerSession已去除ExtensionFields及任意索引，列明原登录/主辅角色/租约序号、资金数值、进离房Promise与ledger、百人订阅Map/Set、备注Map、座位视角key/offset及牛牛/三公水合时间字段。PlayerSession仍是Partial<GameSession>，兼容旧会话字段缺省，不假定userId/鉴权标记必有。name/icon保持unknown；RoomMember及德州seat/observer/session的姓名声明同步为原可透传值，不新增String转换。

网络forEachPlayer/sessionFor在原owner出口解释完整会话，保原session/Map引用，不复制备注或订阅；比赛旧最小会话投影补同对象unknown视图。四个文件擦除类型后AST保持，不变更身份/资金/游戏状态。旧测试中刻意缺省的离桌ledger/seatView、GC夹具附加member均只补局部测试类型，不填新运行字段或放宽生产合同。

原46项会话/离桌任务/百人订阅/网络帧/快照及GC和新增三项合同与未声明字段/错误身份和任务拒绝、真实德州旁观姓名原值、实际handler替换保备注/视角/订阅及旧join回归通过。新旧入口读取同会话，心跳不等待或清掉进房任务，后续业务仍等原任务完成再清相等引用；钱包/订阅contexts不变。新增测试仅隔离对象/会话与实际handler，无业务后端或资金操作；RoomState/RoomMember等兼容扩展及测试/脚本仍待迁移。

shared/types中的RoomMember已去除ExtensionFields及任意索引，列明原座位/筹码/状态/带入期限、离桌标记与会话、公开展示字段及只读私牌数组。字段仍按原共享语义可缺省，私牌由具体游戏拥有，共享消费者不通过通用成员接口修改牌数组；姓名保持unknown不新增字符串转换。报告入口对原runtime投影补unknown视图，不添加或复制运行对象；两个文件擦除类型后AST保持。

原37项座位准入/超时、无展示桌流程、玩家面板、比赛记录隔离与回放及新增三项合同和错误身份/筹码/未声明字段拒绝、真实公开投影隐藏私牌/离桌账户、实际资金成员跨handler替换与重复起立防双释放回归通过。新带入夹具初次误以为carryRecord返回原引用，已改为核对原token/tableKey/amount/过期时点，不改快照函数；日志隐私夹具的额外token只在局部测试声明，不给生产成员增加任意扩展。

成员/房间/会话引用和带入归属跨版本保持，公开视图不包含hole/departureSession或内部离桌标记，原成员仍保原牌数组/账户引用。新增测试仅隔离内存钱包/成员及真实handler，无生产后端/玩家/资金操作。RoomState/GameTable/hand内部动态扩展以及测试/脚本仍待迁移，不称整个房间状态已无any。

shared/types中的GameTable共享基类已去除ExtensionFields及任意索引，补原createdAt/expiresAt/closing/retired/standby/startAt等生命周期字段，closureTask/admissionTask/partialCarryOutTask/hundredCycleTask明确为原Promise合同，fairCodes/fairPersistence接实际验牌类型。字段保持原可缺省与百人cycle的null空闲标记；RoomState虽仍兼容玩法扩展，已声明的这些字段不能被任意值覆盖。各玩法hand结构仍单独待迁移，不把基类收紧称为整个RoomState已完成。

主工厂给SmartTable最小消费视图的tableIo适配补原提供方能力解释：智能投注原只检查任务真值，不假称其整个最小桌已验证为共享完整桌，也不改同步接单/IO顺序。shared/types与主工厂擦除类型后AST保持，未添加运行校验/默认状态/对象复制或额外模块归属。

原38项异步结算/房间到期/百人周期/验牌持久化与新增两项合同和非法任务/验牌字段拒绝、真实handler替换保房间/成员/手牌/原Promise与时钟回归通过。原四类任务和验牌Map/状态仍是原对象，心跳未触发余额读取/持久化或重复任务。新增测试仅隔离房间/任务与实际handler，无业务后端/资金操作；RoomState/hand扩展以及测试/脚本仍待迁移。

RoomState共用的清桌账本closure、部分带出partialCarryOut、逐局准入roundAdmission与roomFeatures已接原RoomClosure/PartialSeatPayout/RoundSeatPayout/RoomStats合同，房间索引/公开ID/实例归属/带入范围和暂停状态补明确数字/布尔字段。shared/types擦除类型后AST保持，不改状态读写顺序；私有RoomState/hand兼容扩展仍在，不能将此称为整个RoomState已消除any。已声明字段的嵌套进度/金额/Map在旧兼容类型上也得到约束。

原44项房间暂停/比赛记录/切桌/带出/真实模块回收与新增三项合同和错误金额/进度/统计/归属拒绝、真实清桌/统计保原引用且不支付、实际handler替换保部分带出/逐局准入/清桌进度及统计回归通过。旧统计最小夹具四处只补局部RoomStats视图，保原缺省对象，不给生产引入缺省统计。房间/成员/会话与账本Map、credited/persisted状态跨版本保持，接管不增加钱包写入。

本批仅隔离对象、原生命周期/统计helper和真实handler，无生产后端/资金操作。全部移除RoomState任意扩展仍需继续按具体玩法和旧调用方投影拆开，本批不以泛化大联合或运行对象复制代替真实边界；各玩法hand内部、测试/脚本也仍待迁移。

百家乐/龙虎共享CardShoeEngine已增加具体TTable泛型，CardShoeContext/ClockContext和CardShoeGame内部调用均保留该具体牌桌类型。默认共享工厂仍返回原完整CardShoeCreatedTable，构造器使用NoInfer防止通用引擎反向推断成缺少牌靴字段的基类。原兼容RoomState公开入口只在既有内部提供方边界解释具体桌，不新增判别器/对象复制或运行校验；两文件擦除类型后AST保持。

原49项百家乐/龙虎规则、冻结赔率、热替换在途结算和庄家权威资金及新增三项合同与错桌引擎/上下文拒绝、真实百家乐原table传入和冻结手牌、真实龙虎冻结底层赔率/牌靴及native快照回归通过。新龙虎报价测试初次误断言currentOdds展示副本引用相同，已按原行为比较副本内容并额外核对preparedHand.areaOdds原引用；固定测试时钟避免两次快照毫秒差异，不改业务倒计时或赔率。

共享基类中prepareHand/currentOdds/applyCycle等调用已得到具体桌约束，外部引擎自身兼容入口尚未全部改成具体桌，不把本批称为全部RoomState已消除any。新增测试仅原游戏/隔离桌和能力夹具，无生产后端/玩家/资金操作；RoomState/hand扩展和测试/脚本仍待继续迁移。

百家乐/龙虎实际引擎导出的prepareHand、currentOdds、applyCycle、快照、路单、阶段与迁移入口已接各自BaccaratTable/DragonTigerTable，不再接RoomState后统一双重断言。百家乐旧独立工厂仍先返回缺少playMode/playerSessions/visitors的BaccaratSeed，仅migrateTable接该种子并在原对象上补齐字段；此初始化处保留具体桌视图，不将尚未初始化的种子假称完整牌桌。两引擎擦除类型后与迁移前运行AST一致，不新增运行校验、字段默认或对象复制。

新增实际导出合同拒绝错游戏牌桌、旧注册表宽视图和未初始化种子；独立百家乐种子重复迁移保持原配置、牌靴、会话集合和已冻结手牌赔率；龙虎原生与多台快照保留各自showdownPoints展示差异和同一个开奖结果。共用多玩法测试仅在已选定提供方处解释原引擎，注册表夹具仅在已知百家乐调用处补具体桌视图，不放宽生产合同。RoomState/hand兼容扩展及其他玩法、测试/脚本仍需继续迁移。

刮刮乐实际引擎的配置/多台快照、state/reveal兼容包装、multiBet、scratchRequest与history导出已接ScratchEngineTable/ScratchEngineSession/ScratchEngineContext，去除旧ScratchEngineHost所携带的RoomState/GameRuntime宽视图。Options也改为具体上下文的可选依赖，不允许从类型合同中覆盖已选牌桌/玩家。客户端请求仍是unknown，按原流程验证；具体服务保留原authoritative标记、异步方法与数值code合同。

GglGame的SlotsGame泛型改为实际ScratchEngineTable；公共GameContext/RoomState调度接口只在已选定刮刮乐的提供方解释具体桌/服务。引擎、合同和GglGame擦除类型后运行AST与迁移前一致，原对象/请求、热模块所有权、消息号与队列没有改变。旧多台测试仅在已知麻将刮刮乐注册表查询后补具体上下文视图，不放宽生产入口。

新增实际导出合同拒绝普通Slots桌、未选玩法的宽上下文、未解析金额和错误服务code；两种刮刮乐的直接state/reveal/history包装保原桌/玩家/服务和请求引用，权威报告确认仍抑制重复报告。原在途购票、失败保存后派奖防重、热替换排队离场、多台授权与RPC归属测试继续验证；RoomState/hand兼容扩展、其他玩法和测试/脚本仍待迁移。

刮刮乐持久化历史list实际导出已改接ScratchHistoryContext，移除ScratchHistoryHost中的RoomState/GameRuntime宽视图及入口双重断言。ScratchEngineRuntime继承实际ScratchHistoryRuntime，ES网关、Redis缓存和pending查询Map贯穿引擎提供方；票据RPC已经具备该合同，直接传原上下文和权威gameId，不再绕经宽类型。通用引擎仍允许runtime缺省，只有原生产历史分支保留必须存在runtime的具体视图，不新增缺省对象或运行校验。

六个生产文件擦除类型后运行AST保持。原历史测试改用带模块泛型的importHotModule，配置、账户、查询、缓存、原始ES行和上下文变更使用实际类型，移除原any；综合引擎旧目录夹具只在已经选择刮刮乐的提供方处补具体历史视图。新增实际导出合同拒绝宽调度上下文、错误金额配置/玩家/查询/缓存TTL和pending结果；真实引擎与RPC跨版本共享一次ES读取、原pending Map及账户队列，180秒缓存不变，历史路径不调用钱包或票据资金RPC。RoomState/hand兼容扩展、其他玩法和测试/脚本仍待迁移。

资源同步工具sync-client-assets、sync-hall-card-assets、sync-user-center-assets已接新的asset-sync-types并整文件纳入strict。下载源/本地目录/玩法包选择/审核开关、最小下载器及响应字节、进度回调、各类报告和原错误消息使用具体类型，去除Record<string,any>选项、any集合和隐式any参数。Cocos配置与原生纹理/字体序列化结构只声明现有代码消费的受信视图，未增加或冒称逐字段远程JSON校验；未识别字段及原错误消息保留unknown。

三个工具擦除类型后运行AST与迁移前一致，仍保留原三次下载尝试、HTTP拒绝终止、独占创建/并发已有文件、无效原图保护、路径及源地址校验和离线audit规则。新增实际导出合同、临时客户端目录中的两次503后成功/并发独占创建保原文件、隔离个人中心目录中的资源发现/无效原图保留/重复离线审核回归。测试不下载外网图片、不调用实际目录同步，原static资源不修改；其他工具及业务动态扩展仍待迁移。

管理菜单与线上后端集成包的build-admin/apply-admin/build-backend/apply-backend四个工具接入integration-types并整文件纳入strict。生成/应用选项、已生成清单、文件哈希/删除标记、待写入项、回滚数组、已审核基线与目录遍历使用具体类型；菜单AST使用实际Acorn节点及原属性/赋值表达式消费视图。原始JSON清单容器的files保持unknown，经既有检查进入具体文件视图，不通过类型声明替换路径、哈希或来源检查；附加审核字段仍按原JSON对象保留。

四个脚本擦除类型后运行AST与迁移前一致。新增实际导出合同、最后一个前端代理格式不支持时保留旧清单和全部载荷、后端只校验模式不落盘及应用后保留额外审核字段回归；原并发编辑拒绝、损坏载荷/路径穿越拒绝、显式删除与备份、部分写入失败后恢复、重复应用回归通过。新测试仅临时目标/包目录，不应用到实际gogames、不运行数据库或服务操作。其他脚本和业务动态扩展仍待迁移。

剩余维护工具rename-backend-databases、integrate-unified-finance、update-hall-room-status与audit-types已整文件纳入strict，新增maintenance-types。数据库角色/允许名称/未知YAML值、精确文本补丁、变更报告、原始/新Buffer及已写入回滚记录使用具体类型；Go函数提取器的源文本、声明结果与筛选集合明确类型；大厅脚本仅补原匹配结果的非空索引，不改变更新逻辑。YAML仍沿原允许名称和全文比较校验，不通过重序列化改写凭证/注释；额外字段保留unknown。

三个实际维护脚本擦除类型后运行AST保持。新增实际导出合同、六服务只校验/末项非法提前拒绝/后续写入失败恢复先前写入/成功应用与重复执行、临时Go源码中的注释与字符串括号/保留旧方法/重复整理提前拒绝、大厅五个真实资源副本更新及重复执行语法/内容回归。原配置、gogames、参考仓库及static不执行修改；Go测试只验证整理内容，不宣称完成Go编译、绑定生成或资金服务联调。其他工具、开发夹具/测试与业务动态扩展仍待迁移。

客户端分析工具extract-client-ws-messages和port-communication-logs已接client-analysis-types并纳入strict：原六类消息族、数值ID、十六进制展示、JSON占位示例、证据路径、候选字段Map/Set和Node内置模块/文本补丁输入使用具体类型。JSON示例只表达原启发式提取结果，未知消息仍保留原缺少证据说明，不冒充协议验证或默认值。原旧版本路径保持，不在本批切换资源版本。

开发启动器cache/dev的子进程/日志流和unknown数据块、大厅本地详情的实际配置/参数/unknown响应字段已接具体类型。HallDevelopmentRecords仅在生产侧声明最小提供方合同，不从生产静态引用cache；原响应仍仅检查code与非空数组容器，不假称逐条验证。开发bindDevToken补成功/拒绝联合类型，成功分支保留原isReEnter，不新增默认值；百人德州开发历史包装的rel连接真实共享导出，去除隐式动态返回。其余开发包装/字符串模块补齐strict include；浏览器脚本字符串本体尚不等于TypeScript已静态检查。

上述运行文件擦除类型后AST保持。新增合同、临时六族枚举与嵌套包体/证据提取、隔离日志移植CLI及MQTT原投递/歧义输入拒绝、VM四服务启动/日志前缀/信号退出、大厅详情令牌优先级/原容器校验回归；原大厅鉴权/应用替换、开发RPC与百人历史/热替换回归继续验证。测试不覆盖原static、输出协议文档、hosts或已有进程；其他测试、嵌入浏览器脚本及业务动态扩展仍待迁移。

大厅开发桥接补丁HALL_DEV_PATCH已从内嵌JS字符串迁移为实际TypeScript函数installHallDevelopmentPatch，浏览器再执行其序列化结果。iframe/DOM样式、MessageEvent<unknown>、loading原接收者/布尔参数/unknown返回值与安装标记接HallDevLoading/Window/Message类型，内部函数本体纳入strict，不再仅检查字符串外壳。输入仍沿原来源判断和type读取，JSON解析后的字段为受信消费视图，不新增协议校验。该函数只在浏览器运行，服务端模块导入仅生成字符串，不启动观察器或定时器。

迁移前字符串与实际序列化结果的完整浏览器运行AST一致，原路由屏蔽、样式重要性、消息来源过滤、loading返回值/this、计时次数与MutationObserver行为保持。新增类型合同、原回调异常与畸形输入/定时器到期、真实补丁模块替换保旧页面hook及两个页面状态隔离回归，原大厅返回/重进和监听器/模块回收继续验证。原客户端大补丁仍为待迁移字符串，本批不将其或全部嵌入浏览器代码称为已迁移。

## 验证

```sh
node test/fixtures/typescript-service-smoke.mts
node test/fixtures/typescript-service-smoke.mts --browser
node --test test/structure/typescript.test.ts
```

隔离启动器为四个 TS 服务选择独立回环端口，开发内存模式、不连接业务后端、不改现有常驻进程。验证 HTTP 健康及原 WS 心跳；浏览器模式使用真实 Chrome，在同一 iframe 顺序进入/退出德州、麻将胡了、赏金女王、再次麻将胡了，只查询入场状态，不购买票据。完整自动化另覆盖牌局、资金确认、百人代理路由、跨实例比赛、旧调用版本和模块回收；实际部署机镜像及正式资金联调仍按既有验收边界执行。

最新开发辅助/客户端工具批次在 Node.js 24.14.1 下，全仓兼容检查及 **463 个不同文件的 strict 检查通过**；新工具合同、两个工具和六个开发模块共九文件进入strict，include 当前464条，原 GameBase.ts 重复一次，按去重统计。tools目录3个、cache目录38个源码已全部明确纳入strict；tools的any参数由19降至0、显式any保持0，cache的any参数由9降至0、显式any由1降至0，scripts的19文件保持0/0。嵌入浏览器脚本的字符串本体仍需单独迁移，不能以外层strict宣称内部JS已静态检查。46项定向回归含新增五项合同/六族提取/日志CLI保原MQTT投递/VM启动日志与退出/本地详情校验，及原大厅/开发RPC/百人历史；4文件并发完整测试 **2218 项通过、0 失败、0 跳过**。其他测试、浏览器脚本及业务RoomState/hand动态扩展仍待迁移，不称全仓已strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单保持12734个文件（另有清单本身），保留原245个业务热模块；七个变更文件擦除类型后运行AST保持。新增工具回归只使用临时版本目录/协议输出、临时日志补丁、VM启动器与注入详情传输，不覆盖原static、原协议文档、hosts或已有进程。未运行真实浏览器、Docker daemon 或线上部署；原客户端版本与通信协议未更改。

此前维护工具批次在 Node.js 24.14.1 下，全仓兼容检查及 **454 个不同文件的 strict 检查通过**；新增maintenance-types、两个维护工具、大厅资源更新和audit-types共五文件进入strict，include 该批455条，原 GameBase.ts 重复一次，按去重统计。scripts目录19个自有源码文件已全部明确纳入strict，类型盘点中该目录any参数由13降至0、显式any由10降至0；本批五文件还经编译器核对无推断为any的局部变量或函数返回。5项定向回归含原YAML文本保持与新增四项合同、六服务预检/先前写入恢复/重复应用、隔离Go源码提取与重复拒绝、五个大厅真实资源副本语法/重复执行；4文件并发完整测试 **2213 项通过、0 失败、0 跳过**。game-server保持0个any参数、3处显式any；shared保持0个any参数、4处显式any。其他工具、cache/测试和业务RoomState/hand动态扩展仍待迁移，不称全仓已strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单保持12734个文件（另有清单本身），保留原245个业务热模块；三个维护脚本擦除类型后运行AST保持。新回归只在临时目录运行维护工具/整理源码/处理资源副本，不修改实际配置、gogames、参考仓库或原static；未执行数据库变更、Go编译/绑定生成、正式资金联调、真实浏览器、Docker daemon 或线上部署。

此前前后端集成包工具批次在 Node.js 24.14.1 下，全仓兼容检查及 **449 个不同文件的 strict 检查通过**；新增integration-types及四个生成/应用工具进入strict，include 该批450条，原 GameBase.ts 重复一次，按去重统计。16项定向回归含新增三项实际导出合同、生成失败保旧包、只校验/备份保留原附加审核字段，以及原并发编辑保护、显式删除和失败回滚；4文件并发完整测试 **2209 项通过、0 失败、0 跳过**。五个文件无any参数、显式any、推断为any的局部变量或函数返回；scripts的any参数由36降至13、显式any由16降至10。game-server保持0个any参数、3处显式any；shared保持0个any参数、4处显式any。其他脚本及业务动态扩展仍待迁移，不称全仓已strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单保持12734个文件（另有清单本身），保留原245个业务热模块；四个工具擦除类型后运行AST保持，不新增热模块。集成包回归只使用临时前后端目录与隔离CLI，不应用到实际gogames、不执行数据库迁移或服务重启；未运行真实浏览器、Docker daemon 或线上部署。原static及第三方代码不转换。

此前资源同步工具批次在 Node.js 24.14.1 下，全仓兼容检查及 **444 个不同文件的 strict 检查通过**；新增asset-sync-types和三个实际同步工具进入strict，include 该批445条，原 GameBase.ts 重复一次，按去重统计。16项定向回归含新增三项合同/重试与并发独占创建/隔离个人中心同步，4文件并发完整测试 **2206 项通过、0 失败、0 跳过**。最后补显式unknown异常和目录读取回退string[]返回注解后，根/strict及16项定向复查通过；运行AST保持。四个文件无any参数、显式any、推断为any的局部变量或函数返回；scripts的any参数由61降至36、显式any由31降至16，其他脚本仍待迁移。game-server保持0个any参数、3处显式any；shared保持0个any参数、4处显式any。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单保持12734个文件（另有清单本身），保留原245个业务热模块；资源同步工具属于离线工具，不新增生产热模块。原三个工具擦除类型后运行AST保持。新回归只在临时目录使用注入下载器或隔离模块/传输，原static不修改、不下载外网资源；未运行真实浏览器、Docker daemon 或线上部署。其他工具、业务RoomState/hand扩展和测试仍待迁移，不称全仓已strict。

此前刮刮乐持久化历史入口批次在 Node.js 24.14.1 下，全仓兼容检查及 **440 个不同文件的 strict 检查通过**；48项定向回归覆盖新增两项实际历史导出合同与引擎/RPC跨替换共用ES查询/原账户队列，以及原隔离、三分钟缓存、异常清理、购票派奖防重与排队离场，4文件并发完整测试 **2203 项通过、0 失败、0 跳过**。strict include 该批441条，原 GameBase.ts 重复一次，按去重统计；持久化历史实际导出及引擎运行依赖接具体历史合同，RPC提供方不再经宽Host断言，原历史测试使用真实模块泛型及类型化夹具。game-server保持0个any参数、3处显式any；shared保持0个any参数、4处显式any；测试any参数由4573降至4559、显式any由2003降至2001。RoomState/hand扩展、其他玩法及测试/脚本仍待迁移，不称全仓已strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单保持12734个文件（另有清单本身），保留原245个业务热模块；六个生产文件擦除类型后运行AST保持。完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、ES历史/票据责任/跨实例会话/百人唯一房间/比赛与资金保护及热模块回收。新增测试仅隔离ES/缓存/队列和实际模块替换，断言历史路径不调钱包或票据资金RPC；未运行真实浏览器、Docker daemon 或线上部署。

此前刮刮乐实际引擎入口批次在 Node.js 24.14.1 下，全仓兼容检查及 **440 个不同文件的 strict 检查通过**；37项定向回归覆盖新增两项实际导出合同与两种游戏直接包装保原引用、原购票/派奖防重/热替换排队离场/多台授权/RPC归属，4文件并发完整测试 **2201 项通过、0 失败、0 跳过**。strict include 该批441条，原 GameBase.ts 重复一次，按去重统计；引擎、合同与GglGame三个文件无显式any，实际导出已接具体ScratchEngineContext/Table/Session，原公共调度边界仅在已选游戏提供方解释。game-server保持0个any参数、3处显式any；shared保持0个any参数、4处显式any。RoomState/hand扩展、其他玩法及测试/脚本仍待迁移，不称全仓已strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单保持12734个文件（另有清单本身），保留原245个业务热模块；三个生产文件擦除类型后运行AST保持。完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、票据所有权/在途队列/跨实例会话/百人唯一房间/比赛与资金保护及热模块回收。新增测试仅隔离桌/会话与注入票据服务，不访问生产后端或真实玩家资金；未运行真实浏览器、Docker daemon 或线上部署。

此前百家乐/龙虎实际引擎入口批次在 Node.js 24.14.1 下，全仓兼容检查及 **440 个不同文件的 strict 检查通过**；36项定向回归覆盖新增三项实际导出合同、独立种子初始化/重复迁移保原引用和冻结价格、龙虎native与multi结果展示，及原热替换在途结算/智能投注/包桌/订阅；4文件并发完整测试 **2199 项通过、0 失败、0 跳过**。strict include 该批441条，原 GameBase.ts 重复一次，按去重统计；两个实际引擎的具体桌参数替代原RoomState兼容参数，旧独立百家乐种子只在原初始化边界解释为完整桌。game-server保持0个any参数、3处显式any；shared保持0个any参数、4处显式any。RoomState/hand任意扩展、其他玩法及测试/脚本仍待迁移，不称全仓已完成strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单保持12734个文件（另有清单本身），保留原245个业务热模块；两引擎擦除类型后运行AST保持。完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、冻结赔率/跨实例会话/百人唯一房间/比赛与资金保护及热模块回收。新增测试仅隔离桌/会话与真实游戏导出，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前百家乐/龙虎共享引擎边界批次在 Node.js 24.14.1 下，全仓兼容检查及 **440 个不同文件的 strict 检查通过**；原49项百家乐/龙虎/热替换结算与庄家资金和新增三项具体桌引擎合同、真实百家乐原引用/冻结价格、龙虎报价副本及冻结底层状态回归通过，4文件并发完整测试 **2196 项通过、0 失败、0 跳过**。strict include 该批441条，原 GameBase.ts 重复一次，按去重统计；CardShoeEngine/Context/ClockContext与基类内部保留具体TTable，两文件无 any 参数、显式 any、推断为any的函数返回/局部变量。game-server保持0个any参数、3处显式any；shared保持0个any参数、4处显式any。该批引擎自身外部兼容入口及RoomState/hand扩展仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单保持12734个文件（另有清单本身），保留原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、冻结手牌赔率/庄家资金/跨实例会话/百人唯一房间/比赛与资金保护及热模块回收。新增测试仅原游戏/隔离桌和能力合同，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前共享房间账本/统计批次在 Node.js 24.14.1 下，全仓兼容检查及 **440 个不同文件的 strict 检查通过**；原44项暂停/切桌/带出/GC与新增三项嵌套合同、真实清桌和统计引用/资金不动、handler替换保原账本进度回归通过，4文件并发完整测试 **2193 项通过、0 失败、0 跳过**。strict include 该批441条，原 GameBase.ts 重复一次，按去重统计；RoomState的清桌/部分带出/逐局准入/统计及房间归属/暂停字段由编译器确认是具体合同或数字布尔值，均非any。shared保持0个any参数、4处显式any；game-server保持0个any参数、3处显式any。私有RoomState/hand任意扩展仍待后续逐玩法迁移，不称整体已消除any。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单保持12734个文件（另有清单本身），保留原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、账本进度/统计引用/跨实例会话/百人唯一房间/比赛与资金保护及热模块回收。新增测试仅隔离对象/原helper及实际handler，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前共享房间基类批次在 Node.js 24.14.1 下，全仓兼容检查及 **440 个不同文件的 strict 检查通过**；原38项生命周期/异步推进/验牌与新增两项任务及proof合同、真实handler替换保原任务/牌桌/时钟/成员回归通过，4文件并发完整测试 **2190 项通过、0 失败、0 跳过**。strict include 该批441条，原 GameBase.ts 重复一次，按去重统计；GameTable经编译器确认无任意字符串索引，原四类任务及FairProof Map/FairPersistence字段均不是any。shared保持0个any参数、4处显式any；game-server保持0个any参数、3处显式any。RoomState与hand玩法内部仍有兼容扩展，不称整个房间状态已完成迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单保持12734个文件（另有清单本身），保留原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、房间异步任务/验牌/生命周期/跨实例会话/百人唯一房间/比赛与资金保护及热模块回收。新增测试仅隔离房间/任务与实际handler，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前房间成员边界批次在 Node.js 24.14.1 下，全仓兼容检查及 **440 个不同文件的 strict 检查通过**；原37项座位准入/超时/面板/比赛记录/回放及新增三项合同与字段拒绝、真实公开投影隐私、实际资金成员跨handler替换和重复起立回归通过，4文件并发完整测试 **2188 项通过、0 失败、0 跳过**。strict include 该批441条，原 GameBase.ts 重复一次，按去重统计；RoomMember经编译器确认无任意字符串索引，明确筹码/座位/离桌/期限与私牌字段，自身无显式any。shared保持0个any参数、4处显式any；game-server保持0个any参数、3处显式any。RoomState/GameTable/hand内部兼容扩展及测试/脚本仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单保持12734个文件（另有清单本身），保留原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、成员隐私/带入防重/跨实例会话/百人唯一房间/比赛与资金保护及热模块回收。新增测试仅隔离内存钱包/成员与实际handler，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前玩家会话边界批次在 Node.js 24.14.1 下，全仓兼容检查及 **440 个不同文件的 strict 检查通过**；原46项会话/离桌/订阅/网络/快照及GC与新增三项合同和未声明字段拒绝、真实旁观姓名透传、主handler替换保原会话状态/旧join回归通过，4文件并发完整测试 **2185 项通过、0 失败、0 跳过**。strict include 该批441条，原 GameBase.ts 重复一次，按去重统计；GameSession/PlayerSession经编译器确认均无任意字符串/数字索引，新增明确身份/异步/订阅/备注/视角字段，两类型自身无显式any。shared保持0个any参数、4处显式any；game-server保持0个any参数、3处显式any。RoomState/RoomMember及其他共享动态状态、测试/脚本仍待迁移，不称全仓已无any。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单保持12734个文件（另有清单本身），保留原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、主辅会话/旧等待/百人唯一房间/跨实例会话/资金与比赛保护和热模块回收。新增测试仅隔离会话/对象及实际handler，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前服务配置边界批次在 Node.js 24.14.1 下，全仓兼容检查及 **440 个不同文件的 strict 检查通过**；原20项四服务配置/部署健康CLI/实际RPC与新增两项unknown扩展合同、原快照控制值/代理端点及独立副本回归通过，4文件并发完整测试 **2182 项通过、0 失败、0 跳过**。strict include 该批441条，原 GameBase.ts 重复一次，按去重统计；ServiceConfig自身无显式any，字符串索引由编译器确认为unknown。shared保持0个any参数、4处显式any；game-server保持0个any参数、3处显式any，本批改善继承配置边界，统计数未变。RoomState/PlayerSession及其他共享状态/测试/脚本仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单保持12734个文件（另有清单本身），保留原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、服务配置/原端点映射/百人唯一房间/跨实例会话/资金与比赛保护和热模块回收。新增测试只使用隔离配置对象与原解析器，无业务后端或资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前共享配置/选房/凭证批次在 Node.js 24.14.1 下，全仓兼容检查及 **440 个不同文件的 strict 检查通过**；原91项机器人/牛牛/暂停/包桌/庄家资金/路由和新增三项未知扩展合同、真实配置引用及payload优先级、百人模式/原行身份回归通过，4文件并发完整测试 **2180 项通过、0 失败、0 跳过**。strict include 该批441条，原 GameBase.ts 重复一次，按去重统计；RoomConfig/GameDefinition/RoomPoolSelection/PlayerCredentials的字符串索引均由编译器确认为unknown，不再继承any扩展。shared保持0个any参数、4处显式any；game-server保持0个any参数、3处显式any，计数不变不代表继承边界没有改善。ServiceConfig、RoomState/PlayerSession及其他动态扩展仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单保持12734个文件（另有清单本身），保留原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、配置及机器人/庄家资金、主工厂旧调用/百人唯一房间/跨实例会话/比赛保护和热模块回收。新增测试仅配置对象及真实工厂/原规范选择，无业务后端或资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前共享注册表/日志边界批次在 Node.js 24.14.1 下，全仓兼容检查及 **440 个不同文件的 strict 检查通过**；原52项注册表/身份安全/分配/路由/资金与新增两项合同及真实快照引用/撤销保护回归通过，4文件并发完整测试 **2177 项通过、0 失败、0 跳过**。strict include 该批441条，原 GameBase.ts 重复一次，按去重统计；原已strict的shared/types收紧GameRegistry/GameSocket/Logger/RedisCommands，四接口自身无显式any/any参数。shared的显式any由10降至4，any参数保持0；game-server保持0个any参数、3处显式any。共享ExtensionFields及房间/玩家/配置内部扩展、测试/脚本仍待收紧，不称全仓已无any。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单保持12734个文件（另有清单本身），保留原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、主工厂/默认版本与旧调用、跨实例会话/百人唯一房间/资金及比赛保护和热模块回收。新增测试仅原注册表/隔离对象及实际事务快照，不新增恢复或资金重放；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 主工厂整文件strict批次在 Node.js 24.14.1 下，全仓兼容检查及 **440 个不同文件的 strict 检查通过**；原67项主入口/会话/麻将与新增四项合同及省略版本启动、依赖版本保持、主handler替换保常驻对象、保存失败双日志不重试回归通过，4文件并发完整测试 **2175 项通过、0 失败、0 跳过**。strict include 该批441条，原 GameBase.ts 重复一次，按去重统计；新增handler-runtime-types和主create-handler进入strict，二者无 any 参数、显式 any、推断为 any 的函数返回/局部变量。麻将三个集合及听牌返回类型补齐后，game-server 的 any 参数由9降至0，显式 any 保持3；这不表示GameRegistry/RoomState及共享扩展已消除any，也不表示其他服务/测试已完成严格迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12734个文件（另有清单本身），保留原245个业务热模块，无新增状态owner；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、主工厂/默认版本与旧调用、麻将规则及资金守恒、跨实例会话/百人唯一房间/资金与比赛保护及热模块回收。新增测试仅隔离内存钱包/房间与实际加载器，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 归属初始化与协调器升级批次在 Node.js 24.14.1 下，全仓兼容检查及 **438 个不同文件的 strict 检查通过**；原78项实际会话/百人代理/主入口/资金回滚与新增四项缓存/拓扑/唯一玩法、关闭等待与后端复用、真实主辅接管、失败不发布及生产拒绝本地fallback回归通过，4文件并发完整测试 **2171 项通过、0 失败、0 跳过**。strict include 该批439条，原 GameBase.ts 重复一次，按去重统计；新增session-upgrade-types及原开发session-coordination进入strict，已有strict的routing/store接入原初始化算法，四个受检文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由10降至9、显式 any 保持3；cache由12降至9个any参数、显式any由3降至1。主常驻能力总体合同及共享扩展仍待迁移，未称整个create-handler strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12733个文件（另有清单本身），保留原245个业务热模块，新增逻辑仍在原routing/store归属内，开发接管仍剔除；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、跨实例会话/百人唯一房间/资金与比赛保护及热模块回收。新测试仅隔离内存后端/会话/提供方夹具，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 游戏目录与房间接管批次在 Node.js 24.14.1 下，全仓兼容检查及 **436 个不同文件的 strict 检查通过**；原70项目录/热替换/切桌/三公/资金回滚与新增四项真实规则配置、能力合同、失败顺序/比赛例外、实际catalog替换保状态回归通过，4文件并发完整测试 **2167 项通过、0 失败、0 跳过**。strict include 该批437条，原 GameBase.ts 重复一次，按去重统计；新增catalog-adoption-types进入strict，已有strict的catalog接入原房间接管并补可选能力声明，三文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由11降至10，显式 any 保持3；主gameOf已有实际目录返回类型，但其余初始化动态导入/专用能力视图及共享扩展仍待迁移，未称整个create-handler strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12732个文件（另有清单本身），保留原245个业务热模块，接管仍在原catalog模块归属内；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、目录/私有钩子回滚/跨实例会话/百人唯一房间/资金与比赛保护及热模块回收。新增测试仅原开发配置/实际游戏/隔离房间和模块夹具，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 展示与开发历史批次在 Node.js 24.14.1 下，全仓兼容检查及 **435 个不同文件的 strict 检查通过**；原36项验牌/历史/主入口和新增四项合同与可见范围、历史引擎优先级、真实HTTP鉴权/旧fallback、真实替换旧入口回归通过，4文件并发完整测试 **2163 项通过、0 失败、0 跳过**。strict include 该批436条，原 GameBase.ts 重复一次，按去重统计；新增handler-display-types及原开发HTTP进入strict，已有strict的game-history接入原展示辅助，三文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由19降至11，显式 any 由4降至3；cache开发HTTP的四个any参数归零，cache其余仍有12个any参数/3处显式any。主初始化/catalog动态边界和共享扩展仍待迁移，未称整个handler strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12731个文件（另有清单本身），保留原245个业务热模块，展示辅助仍在原game-history模块归属内，开发HTTP仍剔除；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原跨实例会话/百人唯一房间/资金与比赛保护及热模块回收。新增HTTP测试仅隔离回环端口，其余为消息/历史能力及实际模块夹具，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 在房消息分发批次在 Node.js 24.14.1 下，全仓兼容检查及 **433 个不同文件的 strict 检查通过**；原52项主入口/面板/座位动作与视角/退出和新增五项合同与暂停/guard、面板应答、反向坐标与原余额分支、等待失效及错误传播、真实替换旧游戏钩子回归通过，4文件并发完整测试 **2159 项通过、0 失败、0 跳过**。strict include 该批434条，原 GameBase.ts 重复一次，按去重统计；新增table-message-types进入strict，已有strict的session-control接入原在房消息分发及退出调度，两文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数保持19、显式 any 保持4，本批收紧原消息/桌/游戏钩子和异步结果；主展示/启动glue及共享扩展仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12730个文件（另有清单本身），保留原245个业务热模块，在房消息仍在原session-control模块归属内；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原跨实例会话/百人单玩法唯一房间/资金与比赛保护及热模块回收。新增测试仅隔离桌/会话/能力、真实seat-view及实际模块夹具，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 房间进入与离房应答批次在 Node.js 24.14.1 下，全仓兼容检查及 **432 个不同文件的 strict 检查通过**；原52项主入口/退出策略/限流/到期和新增四项合同与进房顺序、资金拒绝/到期及丢租约、就绪等待/已离房应答、真实替换旧join和新任务保护回归通过，4文件并发完整测试 **2154 项通过、0 失败、0 跳过**。strict include 该批433条，原 GameBase.ts 重复一次，按去重统计；新增room-entry-types进入strict，已有strict的session-control接入原房间进入与已离房应答分支，两文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数保持19、显式 any 保持4，本批收紧原桌/会话/异步能力边界；在房消息分发/实际退出调度、展示及共享扩展等仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12729个文件（另有清单本身），保留原245个业务热模块，进房处理仍在原session-control模块归属内；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原跨实例会话/百人单玩法唯一房间/资金与比赛保护及热模块回收。新增测试仅隔离桌/会话/资金检查与实际模块夹具，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 百人业务路由批次在 Node.js 24.14.1 下，全仓兼容检查及 **431 个不同文件的 strict 检查通过**；原24项真实百人/代理/主入口和新增四项合同与contexts/目标范围及slots配置/历史成员和进出房/真实替换等待owner回归通过，4文件并发完整测试 **2150 项通过、0 失败、0 跳过**。strict include 该批432条，原 GameBase.ts 重复一次，按去重统计；新增hundred-routing-types进入strict，已有strict的hundred-subscriptions实际接入原百人分支及退出，两文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由20降至19，显式 any 保持4；剩余普通房间进出/消息分发及共享扩展等仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12728个文件（另有清单本身），保留原245个业务热模块，百人路由仍在原hundred-subscriptions模块归属内；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原跨实例会话/百人单玩法唯一房间/资金与比赛保护及热模块回收。新增测试仅隔离会话/原订阅控制器/游戏能力及实际模块夹具，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 消息解析与准入批次在 Node.js 24.14.1 下，全仓兼容检查及 **430 个不同文件的 strict 检查通过**；原48项codec/会话/限流/排队与新增四项合同和JSON/二进制边界、心跳登录优先、等待后的会话失效、真实替换旧业务闭包回归通过，4文件并发完整测试 **2146 项通过、0 失败、0 跳过**。strict include 该批431条，原 GameBase.ts 重复一次，按去重统计；新增message-processing-types进入strict，已有strict的session-control实际接入解析与准入，两文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由23降至20，显式 any 保持4；剩余主业务方法接unknown载荷/原最小会话后再解释字段，不据此称整段主业务或共享扩展已strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12727个文件（另有清单本身），保留原245个业务热模块，解析处理仍在原session-control模块归属内；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原跨实例会话/百人辅助配对/资金与比赛保护及热模块回收。新增测试仅隔离消息/会话/等待任务与实际模块夹具，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 主登录批次在 Node.js 24.14.1 下，全仓兼容检查及 **429 个不同文件的 strict 检查通过**；原56项会话/限流/主入口和新增四项合同资料投影/登录失败保旧会话/目录与百人归属/真实替换迟到鉴权回归通过，4文件并发完整测试 **2142 项通过、0 失败、0 跳过**。strict include 该批430条，原 GameBase.ts 重复一次，按去重统计；新增room-login-types进入strict，已有strict的session-control实际接入原登录分支，两文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数保持23、显式 any 保持4，本批主要收紧原登录局部变量/资料/异步能力边界，不以参数总数冒充迁移程度；主消息解析/业务路由及共享扩展等仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12726个文件（另有清单本身），保留原245个业务热模块，登录仍在原session-control模块归属内；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原跨实例会话/百人辅助配对/资金与比赛保护及热模块回收。新增测试仅隔离身份/资料/钱包load和实际控制器/模块夹具，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 定时推进批次在 Node.js 24.14.1 下，全仓兼容检查及 **428 个不同文件的 strict 检查通过**；原51项异步顺序/到期/暂停/消息限流和新增五项合同与真实替换批次/续租、旧离桌tail、智能任务/引擎后房间保护、生产暂停与排空、异常关联回归通过，4文件并发完整测试 **2138 项通过、0 失败、0 跳过**。strict include 该批429条，原 GameBase.ts 重复一次，按去重统计；新增room-tick-types进入strict，已有strict的room-lifecycle接入原tick，二者无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由29降至23，显式 any 由5降至4；主二进制登录/业务消息及共享扩展等仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12725个文件（另有清单本身），保留原245个业务热模块，tick仍在原room-lifecycle模块归属内；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原跨实例路由/百人单玩法唯一房间/资金与比赛保护、异步推进与热模块回收。新增测试仅隔离事务上下文/桌/常驻任务/实际模块夹具，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 大厅内部查询批次在 Node.js 24.14.1 下，全仓兼容检查及 **427 个不同文件的 strict 检查通过**；原35项分配/准入/多实例/百人代理/主入口相关回归和新增四项合同与权限/带入及分配错误/权威公正码与dev查询/真实工厂替换等待和惰性加载回归通过，4文件并发完整测试 **2133 项通过、0 失败、0 跳过**。strict include 该批428条，原 GameBase.ts 重复一次，按去重统计；新增room-query-types进入strict，已有strict的room-pool接入原internalRoomPool，二者无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由32降至29，显式 any 由7降至5；主二进制登录/业务消息与tick编排及共享扩展等仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12724个文件（另有清单本身），保留原245个业务热模块，查询处理仍在原room-pool模块归属内；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原跨实例路由/百人单玩法唯一房间/资金与比赛保护及热模块回收。新增测试只用隔离桌/身份/资料/权威公正码提供方及实际模块夹具，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 房间准入批次在 Node.js 24.14.1 下，全仓兼容检查及 **426 个不同文件的 strict 检查通过**；原31项分配/多实例/百人代理/主入口和新增四项合同与归属/资金拒绝、旧ID/配置/比赛限制、百人玩法/已有桌优先、实际工厂替换回归通过，4文件并发完整测试 **2129 项通过、0 失败、0 跳过**。strict include 该批427条，原 GameBase.ts 重复一次，按去重统计；新增room-access-types进入strict，已有strict的room-pool接入三段原准入算法，两文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由35降至32，显式 any 由8降至7；主JSON/二进制消息编排和共享扩展等仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12723个文件（另有清单本身），保留原245个业务热模块，准入算法仍在原room-pool模块归属内；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原跨实例路由/百人单玩法唯一房间/资金与比赛保护及热模块回收。新增测试只用隔离桌/注册表/实际工厂，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 座位视角批次在 Node.js 24.14.1 下，全仓兼容检查及 **425 个不同文件的 strict 检查通过**；原61项视角/Blackjack/Sgay/模块回收/发送与新增四项合同与五游戏边界/offset归属/赌场余额/真实模块替换回归通过，4文件并发完整测试 **2125 项通过、0 失败、0 跳过**。strict include 该批426条，原 GameBase.ts 重复一次，按去重统计；seat-view与seat-view-types进入strict，更新后的room-transport-types接实际导出，三文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由44降至35，显式 any 由10降至8；主handler解析/路由及旧共享扩展等仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12722个文件（另有清单本身），沿用原245个业务热模块，座位适配仍在原模块归属内；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原连接视角/旁观私牌/百人/公正码与钱包延迟、比赛及资金保护和热模块回收。新增测试仅隔离消息/桌/实际模块夹具，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 消息发送/房间广播批次在 Node.js 24.14.1 下，全仓兼容检查及 **423 个不同文件的 strict 检查通过**；原22项实际座位视角/百人订阅/主入口测试及新增四项合同备注/私有消息范围/百人上下文/替换held发送回归通过，4文件并发完整测试 **2121 项通过、0 失败、0 跳过**。strict include 该批424条，原 GameBase.ts 重复一次，按去重统计；新增 room-transport-types，已有strict的hundred-subscriptions实际接入四段原发送算法，二者无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由65降至44，显式 any 由12降至10；主解析/路由、seatView内部及共享扩展等在该批仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12721个文件（另有清单本身），沿用原245个业务热模块，未增加发送模块归属；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原代理广播/旁观私有字段/百人上下文/公正码和钱包延迟、比赛与资金保护及热模块回收。新增测试仅隔离帧/注册表/实际模块，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 房间到期清理批次在 Node.js 24.14.1 下，全仓兼容检查及 **422 个不同文件的 strict 检查通过**；原24项寿命/到期带出/回收测试及新增四项合同与session范围/替换在途带出/持久化失败进度与新房间保护/带入离线与拒绝回归通过，4文件并发完整测试 **2117 项通过、0 失败、0 跳过**。strict include 该批423条，原 GameBase.ts 重复一次，按去重统计；新增 room-expiry-types，已有strict的room-lifecycle实际接入原expireRoom，二者无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由66降至65，显式 any 由14降至12；主handler其余解析/路由及共享扩展等仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12720个文件（另有清单本身），沿用原245个业务热模块，未增加到期模块归属；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、到期清理/原带出进度/断线、比赛及资金保护和热模块回收。新增测试仅隔离payout/内存账户/模块版本，没有生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 进出房等待/离桌收尾批次在 Node.js 24.14.1 下，全仓兼容检查及 **421 个不同文件的 strict 检查通过**；原52项进出房/限流/会话测试及新增四项旧任务与新等待/替换在途带出/持久化失败明确重试/断线失败join与在座拒绝回归通过，4文件并发完整测试 **2113 项通过、0 失败、0 跳过**。strict include 该批422条，原 GameBase.ts 重复一次，按去重统计；新增 room-departure-types，已有strict的session-control实际接入六段原算法，二者无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由73降至66，显式 any 仍为14；主handler其余解析/路由/到期清理等仍未整体strict，共享扩展及浏览器字符串仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12719个文件（另有清单本身），沿用原245个业务热模块，未增加离桌模块归属；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原离桌/断线/带出与失败进度、比赛及资金保护和热模块回收。新增测试仅用隔离ledger/等待任务/实际工厂模块，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 主消息排队/断线任务批次在 Node.js 24.14.1 下，全仓兼容检查及 **420 个不同文件的 strict 检查通过**；原41项限流/实际会话/GC测试及新增四项合同与豁免/替换满实例容量/旧closeTask与cleanup/同步失败回归通过，4文件并发完整测试 **2109 项通过、0 失败、0 跳过**。strict include 该批421条，原 GameBase.ts 重复一次，按去重统计；新增 request-dispatch-types，已有strict的session-control实际接入两个原入口算法，二者无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由76降至73，显式 any 仍为14；主handler其余解析/路由/结算仍未整体strict，共享扩展及浏览器字符串等仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12718个文件（另有清单本身），沿用原245个业务热模块，未增加队列模块归属；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、消息上限/原心跳/票务豁免/在途断线、资金与比赛保护和热模块回收。新增测试只用隔离队列/实际工厂模块版本，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 比赛控制器批次在 Node.js 24.14.1 下，全仓兼容检查及 **419 个不同文件的 strict 检查通过**；原23项比赛流程/暂停/虚拟积分隔离/回收与新增四项合同/故障作废迟到开桌/替换期间两阶段检查点/坏名单旧控制序号回归通过，4文件并发完整测试 **2105 项通过、0 失败、0 跳过**。strict include 该批420条，原 GameBase.ts 重复一次，按去重统计；tournament及其types无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由159降至76，显式 any 由29降至14；主handler、共享扩展及浏览器字符串等仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12717个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、比赛检查点/合桌/暂停/最终奖励确认、异常作废全额退款和原资金保护及热模块回收。新增测试仅隔离比赛状态/原签名/模块版本，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 固定智能投注控制器批次在 Node.js 24.14.1 下，全仓兼容检查及 **417 个不同文件的 strict 检查通过**；原21项真实统一资金/跨实例/ES失败推进/任务清理及回收测试与新增四项合同/非法输入无副作用/旧save和新pending/停止等待及重复结算回归通过，4文件并发完整测试 **2101 项通过、0 失败、0 跳过**。strict include 该批418条，原 GameBase.ts 重复一次，按去重统计；smart-bet及其types无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由203降至159，显式 any 由32降至29；比赛/主handler、共享扩展及浏览器字符串仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12716个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、智能任务原下注/受理停止/结算/跨实例控制、原资金及比赛保护和热模块回收。新增测试只用隔离任务/存储回执/模块版本，无生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 常驻启动/调度批次在 Node.js 24.14.1 下，全仓兼容检查及 **415 个不同文件的 strict 检查通过**；原15项热加载/常驻tick及新增四项实际main/旧请求与慢tick替换/lease拒流与失败/故障范围及退出回归通过，4文件并发完整测试 **2097 项通过、0 失败、0 跳过**。strict include 该批416条，原 GameBase.ts 重复一次，按去重统计；boot/hot/boot-types与共享resident-tick/finance-policy五文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由214降至203，显式 any 由36降至32；shared的any参数由6降至0、显式any由13降至10。主handler/比赛/智能投注、共享扩展和浏览器字符串仍待迁移，不能以参数统计为0称全仓完成。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12715个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原实例租约/连接/忙tick/资金及比赛保护和热模块回收。新增测试只替换启动依赖/端口并使用隔离HTTP/WS，没有生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 登录会话/撤销监听批次在 Node.js 24.14.1 下，全仓兼容检查及 **410 个不同文件的 strict 检查通过**；原23项会话/主副配对/跨实例/带入及回收测试和新增四项合同/替换清理队列/混合续期失败/迟到释放回归通过，4文件并发完整测试 **2093 项通过、0 失败、0 跳过**。strict include 该批411条，原 GameBase.ts 重复一次，按去重统计；session-control及其types、共享revocation-listener及其types四文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由239降至214，显式 any 由43降至36；shared的any参数由10降至6。其他游戏服编排/共享扩展及浏览器字符串仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12714个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原登录互斥/百人配对/在途资金及旧订阅回收。新增测试只用隔离registry/内存协调/模块版本，无生产玩家/后端/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 百人大厅快照批次在 Node.js 24.14.1 下，全仓兼容检查及 **406 个不同文件的 strict 检查通过**；原10项公开卡片/HTTP/跨版本测试及新增四项合同VIP/私有getter与路单/纯预览代理隔离/实际模块只读回归通过，4文件并发完整测试 **2089 项通过、0 失败、0 跳过**。strict include 该批407条，原 GameBase.ts 重复一次，按去重统计；新增 hundred-lobby-types 及原 hundred-lobby，二者无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由243降至239，显式 any 由47降至43；RoomConfig和共享扩展、其他游戏服编排及浏览器字符串仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12712个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、百人代理单玩法唯一房间/公开状态/原连接及资金保护和热模块回收。新增测试仅用隔离预览/原对象和模块版本，没有生产后端/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 game-server 普通房间池批次在 Node.js 24.14.1 下，全仓兼容检查及 **404 个不同文件的 strict 检查通过**；原18项房间/目录/回收测试及新增四项合同/替换期间旧Redis预留/失败释放/分区与坏index回归通过，4文件并发完整测试 **2085 项通过、0 失败、0 跳过**。strict include 该批405条，原 GameBase.ts 重复一次，按去重统计；新增 room-pool-types 及原 room-pool，二者无 any 参数、显式 any、推断为 any 的函数返回/局部变量。game-server 的 any 参数由263降至243，显式 any 由48降至47；RoomConfig及共享扩展、其他游戏服编排和浏览器字符串等仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12711个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、各玩法选房/跨实例分桌/Redis单调身份/旧进度及资金保护和热模块回收。新增测试仅隔离房间工厂/索引回执与模块版本，无生产玩家/后端/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 hall 主 HTTP 入口批次在 Node.js 24.14.1 下，全仓兼容检查及 **402 个不同文件的 strict 检查通过**；原144项hall回归及新增五项合同/代理scope与query覆盖/钱包独立失败/预检坏JSON与转桌输入/真实HTTP替换回归通过，4文件并发完整测试 **2081 项通过、0 失败、0 跳过**。strict include 该批403条，原 GameBase.ts 重复一次，按去重统计；新增 http-types 及原 create-app，二者无 any 参数、显式 any、推断为 any 的函数返回/局部变量。hall 的 any 参数由41降至0，显式 any 由2降至1，仅旧rel泛型兼容；浏览器字符串脚本、共享扩展及其他服务动态边界仍待迁移，不能据此称全仓完成。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12710个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原鉴权/代理范围/比赛支付/桌主与历史边界、热更新及资金保护和旧模块回收。新增测试仅隔离HTTP/缓存及开发模块合同对照，无生产后端或资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 hall 浏览器房间状态组件批次在 Node.js 24.14.1 下，全仓兼容检查及 **400 个不同文件的 strict 检查通过**；新增四项合同/多房间共享计时器清理/引用基线配色/坏时钟及独立牌路径回归，4文件并发完整测试 **2076 项通过、0 失败、0 跳过**。strict include 该批401条，原 GameBase.ts 重复一次，按去重统计；新增 room-status-types 及原 room-status-view，二者无 any 参数、显式 any、推断为 any 的函数返回/局部变量。hall 的 any 参数由45降至41，显式 any 由3降至2；主HTTP、浏览器字符串脚本及共享扩展等仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12709个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、所有百人静态卡片/阶段兼容、原热更新/资金保护及旧模块回收。新增测试仅用独立VM/原序列化函数与计时夹具，没有执行静态写入脚本或修改原static，没有业务后端或资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 hall 房间选择批次在 Node.js 24.14.1 下，全仓兼容检查及 **398 个不同文件的 strict 检查通过**；新增四项合同与原行引用/百人去重和索引/宿主JSON与入口/实际模块工厂回归，4文件并发完整测试 **2072 项通过、0 失败、0 跳过**。strict include 该批399条，原 GameBase.ts 重复一次，按去重统计；新增 room-selection-types 及原 rooms，二者无 any 参数、显式 any、推断为 any 的函数返回/局部变量。hall 的 any 参数由73降至45，显式 any 由9降至3；主HTTP、浏览器状态组件和共享扩展等仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12708个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、各玩法选房/百人代理单玩法唯一房间、跨实例分桌/重连及原资金保护和旧模块回收。新增测试只用隔离选择/原行与模块工厂，无生产后端或资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 hall 比赛/房间展示适配批次在 Node.js 24.14.1 下，全仓兼容检查及 **396 个不同文件的 strict 检查通过**；新增四项合同/奖励排行与输入引用/错误边界与payload/实际模块版本回归，4文件并发完整测试 **2068 项通过、0 失败、0 跳过**。strict include 该批397条，原 GameBase.ts 重复一次，按去重统计；新增 client-display-types 及原 to-client，二者无 any 参数、显式 any、推断为 any 的函数返回/局部变量。hall 的 any 参数由97降至73，显式 any 由12降至9；主HTTP、房间选择/浏览器组件和共享扩展等仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12707个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原比赛/房间协议兼容、热更新/资金保护和旧模块回收。新增测试只用实际展示函数、原输入和隔离模块加载，无生产后端或资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 hall 常驻启动/开发代理批次在 Node.js 24.14.1 下，全仓兼容检查及 **394 个不同文件的 strict 检查通过**；新增五项实际启动函数/失败加载保旧应用/HTTP流转发与不可用/排队WS回归，4文件并发完整测试 **2064 项通过、0 失败、0 跳过**。strict include 该批395条，原 GameBase.ts 重复一次，按去重统计；新增 boot-types 及原 boot/game-proxy/static-proxy，四文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。client_web原动态字段补具体配置类型后，clientWeb局部也不再any。hall 的 any 参数由113降至97，显式 any 由15降至12；主HTTP、展示适配、浏览器字符串和共享扩展等仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12706个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原HTTP/WS代理上限与连接语义、比赛/资金保护及旧模块回收。新增测试只替换启动依赖/端口并使用隔离HTTP/WS，无生产RPC/玩家/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 hall 常驻缓存批次在 Node.js 24.14.1 下，全仓兼容检查及 **390 个不同文件的 strict 检查通过**；hall 的127项测试通过，新增四项合同引用/序号删除隔离/实际模块版本挂接/损坏消息回归，4文件并发完整测试 **2059 项通过、0 失败、0 跳过**。strict include 该批391条，原 GameBase.ts 重复一次，按去重统计；新增 store-types 及原 store，二者无 any 参数、显式 any、推断为 any 的函数返回/局部变量。hall 的 any 参数由131降至113，显式 any 由16降至15；原RoomConfig共享扩展、主HTTP/常驻启动、浏览器字符串脚本及game-server动态边界仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12705个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、比赛快照/元数据/资金保护及旧模块回收。新增测试仅用隔离缓存和模块版本挂接夹具，没有新增线上store替换能力或业务后端/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 hall 比赛/公正码/智能投注转发批次在 Node.js 24.14.1 下，全仓兼容检查及 **388 个不同文件的 strict 检查通过**；新增五项合同/真实HTTP快照与支付/真实WS固定操作/公正码错误/真实替换旧报名回归，4文件并发完整测试 **2055 项通过、0 失败、0 跳过**。strict include 该批389条，原 GameBase.ts 重复一次，按去重统计；新增 forward-types 及原 match-client/fair-code/smart-bet，四文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。hall 的 any 参数由137降至131，显式 any 仍为16；缓存/主HTTP/常驻启动、浏览器字符串脚本及game-server动态边界仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12704个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原公正码/智能策略/比赛支付和快照保护及旧模块回收。新增测试仅用隔离回环HTTP/WS及实际模块替换，没有生产后端或实际资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前 hall 网页入口/静态响应适配批次在 Node.js 24.14.1 下，全仓兼容检查及 **384 个不同文件的 strict 检查通过**；hall 的118项测试通过，新增四项合同/真实HTTP路由/真实替换在途请求与资源刷新/布局保护回归，4文件并发完整测试 **2050 项通过、0 失败、0 跳过**。strict include 该批385条，原 GameBase.ts 重复一次，按去重统计；新增 web-types 和原 web/room-list-refresh，三文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。hall 的 any 参数由182降至137，显式 any 仍为16；其他hall业务HTTP/启动、开发和共享浏览器字符串脚本、game-server动态边界仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12703个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原代理路由/客户端兼容及热模块回收。部署上下文首次检查发现开发补丁的类型导入依赖cache，已改为生产侧最小合同并对照实际模块后复查通过。新增测试仅用隔离HTTP/资源副本和实际模块替换，原static只读，不调用生产后端或资金；未运行真实浏览器、Docker daemon 或线上部署。

此前 hall 房间服请求/分桌路由批次在 Node.js 24.14.1 下，全仓兼容检查及 **381 个不同文件的 strict 检查通过**；hall 的114项测试通过，新增四项合同/真实WS响应/带入保护/真实替换回归，4文件并发完整测试 **2046 项通过、0 失败、0 跳过**。strict include 该批382条，原 GameBase.ts 重复一次，按去重统计；新增 room-pool-types 和原 room-pool，二者无 any 参数、显式 any、推断为 any 的函数返回/局部变量。hall 的 any 参数由225降至182，显式 any 由22降至16；其他hall业务/启动及game-server动态边界仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12702个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、百人代理单玩法唯一房间、跨实例同桌/带入/资金保护及旧模块回收。新增测试仅用隔离回环WS和实际模块替换，不调用生产后端或资金；未运行真实浏览器、Docker daemon 或线上部署。

此前管理页面启动批次在 Node.js 24.14.1 下，全仓兼容检查及 **379 个不同文件的 strict 检查通过**；新增四项完整生成页初始化/凭证切换/退出清理/切页旧刷新回归，4文件并发完整测试 **2042 项通过、0 失败、0 跳过**。strict include 该批380条，原 GameBase.ts 重复一次，按去重统计；新增 admin-bootstrap-types，原 admin-forms 新增实际类型化的启动及事件绑定。工厂及合同无 any 参数、显式 any、推断为 any 的函数返回/局部变量；match为45个文件、0个any参数、1处rel兼容泛型any。该管理页面的字符串业务脚本已完成抽取，不能据此宣称全仓严格迁移完成。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12701个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原管理权限/比赛资金保护/页面及热模块回收。新增测试仅用实际生成页面和DOM/计时/请求VM夹具，没有实际管理资金或生产后端操作；未运行真实浏览器、Docker daemon 或线上部署。

此前管理列表批次在 Node.js 24.14.1 下，全仓兼容检查及 **378 个不同文件的 strict 检查通过**；新增五项状态筛选VM/管理文本诊断/盲注容错/真实替换旧读取/操作身份回归，4文件并发完整测试 **2038 项通过、0 失败、0 跳过**。strict include 该批379条，原 GameBase.ts 重复一次，按去重统计；新增 admin-list-types，已有 strict 的 admin-forms 新增六段实际类型化列表逻辑。工厂及合同无 any 参数、显式 any、推断为 any 的函数返回/局部变量；match继续0个any参数、1处rel兼容泛型any。页面启动与事件绑定在该批仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12700个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原页面UI/代理与操作保护及回收。新增测试仅用DOM/刷新票据/VM/实际模块替换和隔离请求夹具，没有执行实际管理资金或生产后端操作；未运行真实浏览器、Docker daemon 或线上部署。

此前身份重置/导航批次在 Node.js 24.14.1 下，全仓兼容检查及 **377 个不同文件的 strict 检查通过**；新增四项完整清理VM/导航票据/真实替换身份请求/旧编辑器响应回归，4文件并发完整测试 **2033 项通过、0 失败、0 跳过**。该批 strict include 为378条，原 GameBase.ts 重复一次，按去重统计；新增 admin-navigation-types，已有 strict 的 admin-forms 新增原五段导航逻辑。工厂及合同无 any 参数、显式 any、推断为 any 的函数返回/局部变量；match保持0个any参数、1处rel兼容泛型any。列表加载/渲染及少量事件绑定在该批仍待抽取。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12699个文件（另有清单本身），仍为原245个业务热模块；全量包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、页面身份/权限/原UI及回收。新增测试使用DOM/原请求和刷新票据/VM/真实模块替换夹具，没有外部消息/生产后端/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前公共UI/轮询批次在 Node.js 24.14.1 下，全仓兼容检查及 **376 个不同文件的 strict 检查通过**；新增五项UI/按钮VM/真实替换锁身份/请求finally/轮询回归，4文件并发完整测试 **2029 项通过、0 失败、0 跳过**。该批 strict include 为377条，原 GameBase.ts 重复一次，按去重统计；新增 admin-ui-types，已有 strict 的 admin-forms 新增实际公共UI与轮询工厂。工厂及合同无 any 参数、显式 any、推断为 any 的函数返回/局部变量；match 继续0个any参数、1处rel兼容泛型any。列表、身份重置和导航等脚本在该批仍待抽取。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12698个文件（另有清单本身），沿用原245个业务热模块；全量包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原页面UI和工厂回收。新增回归仅用DOM/计时控制/原锁/VM/真实模块替换夹具，无生产后端或资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前比赛/盲注事件批次在 Node.js 24.14.1 下，全仓兼容检查及 **375 个不同文件的 strict 检查通过**；新增四项独立VM默认/保存失败重试/真实替换/身份关闭回归，4文件并发完整测试 **2024 项通过、0 失败、0 跳过**。该批 strict include 为376条，原 GameBase.ts 重复一次，按去重统计；新增 admin-match-event-types，已有 strict 的 admin-forms 新增实际六事件工厂。工厂及合同无 any 参数、显式 any、推断为 any 的函数返回/局部变量；match 保持0个any参数、1处rel兼容泛型any。列表、公共UI和定时脚本在该批仍待抽取。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12697个文件（另有清单本身），沿用原245个业务热模块；全量包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、完整页面语法/原UI与回收。新增回归只使用原锁/字段数据和隔离DOM/请求/VM/真实模块替换，无生产存储/发券/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前操作配置/发券提交批次在 Node.js 24.14.1 下，全仓兼容检查及 **374 个不同文件的 strict 检查通过**；新增四项保存/发行失败重试/真实替换/独立VM回归，4文件并发完整测试 **2020 项通过、0 失败、0 跳过**。该批 strict include 为375条，原 GameBase.ts 重复一次，按去重统计；新增 admin-save-types，已有 strict 的 admin-forms 新增实际类型化提交工厂。工厂及合同无 any 参数、显式 any、推断为 any 的函数返回/局部变量；match 保持0个any参数、1处rel兼容泛型any。其他比赛/盲注表单事件、列表和定时脚本在该批仍待抽取。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12696个文件（另有清单本身），仍为原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原页面行为及工厂回收。新增回归只使用原锁/字段函数和隔离请求/DOM/VM/实际模块替换，没有真实发券、资金或生产后端操作；未运行真实浏览器、Docker daemon 或线上部署。

此前操作模板编辑器批次在 Node.js 24.14.1 下，全仓兼容检查及 **373 个不同文件的 strict 检查通过**；新增四项配置/异步竞态/真实替换身份重置/独立VM发券回归，4文件并发完整测试 **2016 项通过、0 失败、0 跳过**。该批 strict include 为374条，原 GameBase.ts 重复一次，按去重统计；新增 admin-operation-types，已有 strict 的 admin-forms 新增操作/发券打开工厂。工厂及合同无 any 参数、显式 any、推断为 any 的函数返回/局部变量；match 仍0个any参数、1处rel兼容泛型any。列表、提交事件和定时刷新在该批仍待抽取。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12695个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、完整页面脚本/原UI与工厂回收。新增回归仅用DOM/VM/真实模块替换夹具，没有调用实际发券/资金或生产后端；未运行真实浏览器、Docker daemon 或线上部署。

此前比赛编辑器批次在 Node.js 24.14.1 下，全仓兼容检查及 **372 个不同文件的 strict 检查通过**；新增四项元数据竞态/切换关闭/真实替换身份重置/独立VM差异回归，4文件并发完整测试 **2012 项通过、0 失败、0 跳过**。该批 strict include 为373条，原 GameBase.ts 重复一次，按去重统计；新增 admin-editor-types，已有 strict 的 admin-forms 新增实际有类型的编辑器工厂。工厂及新合同无 any 参数、显式 any、推断为 any 的函数返回/局部变量；match 继续0个any参数、1处rel兼容泛型any。其他操作模板编辑、列表与定时脚本在该批仍待抽取。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12694个文件（另有清单本身），沿用原245个业务热模块；全量包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、完整页面脚本/原UI/工厂回收。新增回归使用DOM能力夹具、VM与实际模块替换，无生产后端/资金操作；未运行真实浏览器、Docker daemon 或线上部署。

此前管理表单字段批次在 Node.js 24.14.1 下，全仓兼容检查及 **371 个不同文件的 strict 检查通过**；新增四项DOM/字段合并/独立VM/真实替换回归，4文件并发完整测试 **2008 项通过、0 失败、0 跳过**。该批 strict include 为372条，原 GameBase.ts 重复一次，按去重统计；新增 admin-field-types，已有 strict 的 admin-forms 现包含实际有类型的字段工厂。工厂及新合同无 any 参数、显式 any、推断为 any 的函数返回/局部变量；match 保持0个any参数和1处rel兼容泛型any。列表/异步编辑/定时器等其他嵌入脚本在该批仍待抽取。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12693个文件（另有清单本身），字段工厂位于原admin-forms模块，仍为245个业务热模块，不引入独立原生ESM历史链；全量包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、完整页面脚本与原UI/回收。新增测试使用能力受限的DOM夹具、VM与实际源码模块替换，未运行真实浏览器、Docker daemon 或线上部署。

此前管理页面辅助函数批次在 Node.js 24.14.1 下，全仓兼容检查及 **370 个不同文件的 strict 检查通过**；新增三项合同/独立VM序列化/真实请求替换回归，4文件并发完整测试 **2004 项通过、0 失败、0 跳过**。该批 strict include 为371条，原 GameBase.ts 重复一次，按去重统计；新增六个 strict 文件（包含仅导出字符串的页面/表单模板）。三个实际辅助函数和新合同无 any 参数、显式 any、推断为 any 的函数返回/局部变量。match 的 any 参数由8降至0、显式 any 由4降至1，剩余为 rel 的兼容泛型默认。模板中直接嵌入的其他浏览器JS在该批仍待抽取，不能称其全部已迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12692个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、页面完整脚本语法/原UI回归和模块回收。新回归使用独立VM/真实模块替换及隔离传输，不发送外部消息或资金；未运行 Docker daemon 或真实浏览器回归，未部署线上。全仓其他服务及旧共享扩展仍待继续迁移。

此前 match HTTP/启动入口批次在 Node.js 24.14.1 下，全仓兼容检查及 **364 个不同文件的 strict 检查通过**；新增三项合同/真实HTTP应用替换/忙调度器回归，4文件并发完整测试 **2001 项通过、0 失败、0 跳过**。该批 strict include 为365条，原 GameBase.ts 重复一次，按去重统计；新增 http-types/create-app/hot/boot 进入 strict，四文件无 any 参数、显式 any、推断为 any 的函数返回/局部变量。match 的 any 参数由90降至8、显式 any 由7降至4。管理页面内部、其他服务和旧共享扩展在该批仍待迁移，不称全仓已 strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12691个文件（另有清单本身），沿用原245个业务热模块；全量包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、match真实业务入口/调度及模块回收。新 HTTP 测试只用隔离回环端口/开发身份与仓库，无外部玩家或资金操作；未运行 Docker daemon 或真实浏览器回归，未部署线上。

此前主编排/用户历史批次在 Node.js 24.14.1 下，全仓兼容检查及 **360 个不同文件的 strict 检查通过**；新增四项合同/身份与生产历史跨替换/开发历史只读回归，首次默认并发全量为1997通过、1失败，失败详情保留在下文。百人路由独立复查通过后，4文件并发完整复跑 **1998 项通过、0 失败、0 跳过**。该批 strict include 为361条，原 GameBase.ts 重复一次，按去重统计；新增 tournament-service-types 与 tournaments 整文件进入 strict，无 any 参数、显式 any、推断为 any 的函数返回/局部变量。match 的 any 参数由108降至90、显式 any 由8降至7。HTTP/启动入口、其他服务及旧共享扩展在该批仍待迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12690个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原主编排/资金/比赛归属及回收。新回归只用隔离身份/仓库/历史提供方夹具，不连接真实资金或外部业务；未运行 Docker daemon 或真实浏览器回归，未部署线上。首次租约测试失败根因尚未确认，不称已修复其稳定性。

此前管理元数据批次在 Node.js 24.14.1 下，全仓兼容检查及 **358 个不同文件的 strict 检查通过**；新增四项合同/发券与发布跨替换/库存及引用保护回归，完整测试 **1994 项通过、0 失败、0 跳过**。该批 strict include 为359条，原 GameBase.ts 重复一次，按去重统计；新增 services/meta-types 和 services/meta 进入 strict，其 any 参数、显式 any、推断为 any 的函数返回/局部变量均为0。match 的 any 参数由131降至108、显式 any 由9降至8。HTTP 入口接真实元数据导出，但用户历史、主编排剩余动态边界和 HTTP/启动入口在该批尚未整链 strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12689个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、元数据/库存/发券代理保护和旧模块回收。新增回归使用原开发仓库与隔离身份/广播夹具，无生产后端或实际资金操作；未运行 Docker daemon 或真实浏览器回归，未部署线上。

此前比赛配置服务批次在 Node.js 24.14.1 下，全仓兼容检查及 **356 个不同文件的 strict 检查通过**；新增四项合同/配置边界/挂起写入跨替换/更新保护回归，完整测试 **1990 项通过、0 失败、0 跳过**。该批 strict include 为357条，原 GameBase.ts 重复一次，按去重统计；新增 services/match-types 和 services/match 进入 strict，其 any 参数、显式 any、推断为 any 的函数返回/局部变量均为0。match 的 any 参数由143降至131、显式 any 由10降至9。主编排接入实际 prepare 类型，但管理元数据、用户历史与 HTTP/启动入口等在该批仍未整链 strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12688个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、配置/资金边界和旧热模块回收。新增配置测试只使用隔离仓库与发布夹具，不连接业务后端或真实资金；未运行 Docker daemon 或真实浏览器回归，未部署线上。

此前排期/事务/广播批次在 Node.js 24.14.1 下，全仓兼容检查及 **354 个不同文件的 strict 检查通过**；新增四项合同/排期与挂起事务跨替换/广播队列回归，完整测试 **1986 项通过、0 失败、0 跳过**。该批 strict include 为355条，原 GameBase.ts 重复一次，按去重统计；新增 orchestration-types 进入 strict，schedule 原日期算法及五个新增编排流程均无 any 参数、显式 any、推断为 any 的函数返回/局部变量。match 的 any 参数由167降至143、显式 any 由14降至10。主仓库业务视图/回调已进入类型，模板服务、用户历史与入口其他动态边界在该批仍未整链 strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12687个文件（另有清单本身），沿用原245个业务热模块；完整回归覆盖无 test/cache 的生产加载、Docker 模式五个 PM2 入口、真实存储事务/比赛资金与原热回收。新增回归使用原开发种子/仓库/模板及真实模块替换，未访问生产存储或真实资金；未运行 Docker daemon 或真实浏览器回归，未部署线上。

此前管理暂停/终止/取消批次在 Node.js 24.14.1 下，全仓兼容检查及 **353 个不同文件的 strict 检查通过**；新增五项合同/暂停与终止跨替换/旧暂停回执/状态保护回归，完整测试 **1982 项通过、0 失败、0 跳过**。该批 strict include 为354条，原 GameBase.ts 重复一次，按去重统计；新增 management-types 进入 strict，admin-match 的原投影与七个新增原流程均无 any 参数、显式 any、推断为 any 的函数返回/局部变量。match 的 any 参数由200降至167、显式 any 由17降至14。主排期/事务状态/广播及其他动态边界在该批仍未整链 strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12686个文件（另有清单本身），沿用原245个业务热模块；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原管理权限/比赛暂停/终止退款/资金防重和热模块回收。新增测试只用隔离事务/牌桌/退款夹具，无真实玩家/资金操作；未运行 Docker daemon 或真实浏览器回归，未部署线上。

此前开赛/故障生命周期批次在 Node.js 24.14.1 下，全仓兼容检查及 **352 个不同文件的 strict 检查通过**；新增五项合同/归属/部分开赛失败/超时跨替换/作废诊断回归，完整测试 **1977 项通过、0 失败、0 跳过**。该批 strict include 为353条，原 GameBase.ts 重复一次，按去重统计；新增 lifecycle-types 进入 strict，tables 五个新增原流程的 any 参数、显式 any、推断为 any 的函数返回/局部变量均为0。match 的 any 参数由232降至200、显式 any 由25降至17。排期/暂停/管理终止外层及完整主状态在该批仍未整链 strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12685个文件（另有清单本身），沿用原245个业务热模块；完整回归覆盖无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原比赛作废退款/实例归属/资金防重与热模块回收。新增回归仅用隔离事务/牌桌/退款夹具，不调用实际资金；未运行 Docker daemon 或真实浏览器回归，未部署线上。

此前检查点编排批次在 Node.js 24.14.1 下，全仓兼容检查及 **351 个不同文件的 strict 检查通过**；新增四项合同/真实替换/旧在途回执/错误响应回归，完整测试 **1972 项通过、0 失败、0 跳过**。该批 strict include 为352条，原 GameBase.ts 重复一次，按去重统计；新增 checkpoint-types 进入 strict，tables 新增原推进流程且其 any 参数、显式 any、推断为 any 的函数返回/局部变量仍均为0。match 的 any 参数由270降至232、显式 any 由39降至25。原 poll 外层完整性异常转作废入口保持原样，排期/开赛/故障管理及主状态在该批仍未整链 strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12684个文件（另有清单本身），沿用原245个业务热模块，推进流程归现有 tables 工厂；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、比赛资金/作废退款、原检查点协议及旧模块回收。新增回归使用隔离事务和牌桌夹具，无真实玩家/资金操作；未运行 Docker daemon 或真实浏览器回归，未部署线上。

此前派奖编排批次在 Node.js 24.14.1 下，全仓兼容检查及 **350 个不同文件的 strict 检查通过**；新增四项合同/真实模块替换/无效回执/分批回归，完整测试 **1968 项通过、0 失败、0 跳过**。该批 strict include 为351条，原 GameBase.ts 重复一次，按去重统计；新增 award-types 进入 strict，payments 新增原派奖流程且其 any 参数、显式 any、推断为 any 的函数返回/局部变量仍均为0。match 的 any 参数由299降至270、显式 any 由42降至39。主编排中完整比赛状态/检查点/排期在该批仍未整链 strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12683个文件（另有清单本身），沿用原245个业务热模块，新增流程仍归既有 payments 工厂；完整回归覆盖无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原权威资金/作废退款及旧模块回收。新增派奖测试使用隔离事务/支付夹具，不调用实际资金；未运行 Docker daemon 或真实浏览器回归，未部署线上。

此前报名支付编排批次在 Node.js 24.14.1 下，全仓兼容检查及 **349 个不同文件的 strict 检查通过**；新增三项合同/真实支付替换/无效回执回归，完整测试 **1964 项通过、0 失败、0 跳过**。该批 strict include 为350条，原 GameBase.ts 重复一次，按去重统计；新增 registration-types 进入 strict，原已 strict 的 payments 新增真实支付处理循环仍无 any 参数、显式 any、推断为 any 的函数返回/局部变量。match 的 any 参数由338降至299、显式 any 由44降至42。主编排报名视图及参数已收紧，但完整状态/检查点/派奖/排期在该批仍未整链 strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12682个文件（另有清单本身），沿用原245个业务热模块，未新建支付模块归属；完整回归包含无 test/cache 的生产加载、Docker 模式五个 PM2 入口、原比赛退款/重入/资金防重及热模块回收。新增回归仅用隔离事务/支付夹具，不访问实际资金；未运行 Docker daemon 或真实浏览器回归，未部署线上。

此前比赛投影/名次/管理作用域批次在 Node.js 24.14.1 下，全仓兼容检查及 **348 个不同文件的 strict 检查通过**；新增三项合同/真实投影与 HTTP 作用域替换回归，完整测试 **1961 项通过、0 失败、0 跳过**。该批 strict include 为349条，原 GameBase.ts 重复一次，按去重统计；该批新增六个 strict 文件，均无 any 参数、显式 any、推断为 any 的函数返回或局部变量。match 的 any 参数由361降至338、显式 any 由47降至44；shared 的 any 参数由20降至10、显式 any 由17降至13。主 tournaments/create-app 在该批仅接入真实辅助模块导出，内部支付/检查点/事务回调仍未整链 strict。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单12681个文件（另有清单本身），完整回归包含无 test/cache 的生产加载、245个业务热模块、Docker 模式五个 PM2 入口、资金防重/比赛作废退款与原热模块回收。新回归只访问隔离测试 HTTP，不访问业务后端；未运行 Docker daemon 或真实浏览器回归，未部署线上。主支付/检查点编排、其他消息处理及旧共享状态扩展仍待迁移。

此前部署脚本/PM2 配置批次在 Node.js 24.14.1 下，全仓兼容检查及 **342 个不同文件的 strict 检查通过**；新增合同和真实健康 CLI 两项回归，完整测试 **1958 项通过、0 失败、0 跳过**。该批 strict include 为343条，原 GameBase.ts 重复一次，按去重统计；该批新增五个 strict 文件，均无 any 参数、显式 any、推断为 any 的函数返回或局部变量。docker 的 any 参数由22降至0、显式 any 由4降至0；根 PM2 配置的 any 参数由8降至0，显式 any 保持0，但 ServiceConfig 内部旧扩展仍未完整迁移。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单仍为12680个文件（另有清单本身），新增部署合同未进入运行包；完整回归包含实际生产加载、245个业务热模块、Docker 模式五个 PM2 入口和真实 Redis/公开 WS 校验。健康 CLI 测试通过隔离端口执行，未占用默认业务端口；未运行 Docker daemon 或真实浏览器回归，未部署线上。业务 handler/比赛主编排、其他脚本和旧共享状态扩展仍待迁移。

此前生产 CJS 工具链批次在 Node.js 24.14.1 下，全仓兼容检查及 **337 个不同文件的 strict 检查通过**；新增合同和真实 CJS 常驻/在途任务两项回归，完整测试 **1956 项通过、0 失败、0 跳过**。该批 strict include 为338条，原 GameBase.ts 重复一次，按去重统计；该批新增五个 strict 文件，均无 any 参数、显式 any、推断为 any 的函数返回或局部变量。scripts 的 any 参数由107降至62，显式 any 由55降至31；其他未迁移脚本仍有动态边界。

四服务独立端口 HTTP/WS 检查、完整 CJS 构建及模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过。生产清单仍为12680个文件（另有清单本身），包含原启动器/runtime/模块清单，不含新增类型源文件；全量覆盖无 test/cache 的生产加载、245个业务热模块、Docker 模式五个 PM2 入口、真实 worker 和旧图回收。未运行 Docker daemon 或真实浏览器回归，未部署线上。业务 handler/比赛主编排、其他脚本/部署工具和旧共享状态扩展仍待迁移。

此前共享热加载器批次在 Node.js 24.14.1 下，全仓兼容检查及 **332 个不同文件的 strict 检查通过**；新增两项合同/真实 TS 工厂回归，完整测试 **1954 项通过、0 失败、0 跳过**。该批 strict include 为333条，原 GameBase.ts 重复一次，按去重统计；该批新增八个 strict 文件，包括四个加载器、新类型、watcher 和 client-web 两个入口。四个运行内核、watcher 与 client-web 入口没有 any 参数、推断为 any 的函数返回或局部变量；新合同与热导入合计保留三处泛型默认 any，供尚未迁移的业务动态调用使用，不称全部调用方已 strict。

此前共享热加载器批次 shared 的 any 参数由102降至20，显式 any 由35降至17；client-web 保持0/0且自有入口链已纳入 strict。四服务独立端口 HTTP/WS 检查通过，该批完整 CJS 生产清单12680个文件（另有清单本身），全量回归覆盖无 test/cache 的生产加载、245个业务热模块和 Docker 模式五个 PM2 入口。模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过；未运行 Docker daemon 或真实浏览器回归，未部署线上。该批尚未迁移的生产 CJS runtime/编译工具由后续批次继续收紧，业务 handler/比赛主编排及旧共享状态扩展仍待迁移。

此前玩家面板批次在 Node.js 24.14.1 下，全仓兼容检查及 **324 个不同文件的 strict 检查通过**；新增三项合同/真实模块替换回归，完整测试 **1952 项通过、0 失败、0 跳过**。该批 strict include 为325条，原 GameBase.ts 重复一次，按去重统计；该批新增两个 strict 文件，其 any 参数、显式 any、推断为 any 的函数返回/局部变量均为0。最终补充头像资料清空时 isValid 返回 null 的精确合同与断言后，根/strict 检查及面板九项定向回归通过；未改变运行代码。

此前玩家面板批次 client-web 的 any 参数由37降至0，显式 any 由4降至0；该批仍未将其静态依赖的共享热加载器内部称为已 strict。四服务独立端口 HTTP/WS 检查通过，该批完整 CJS 生产清单12679个文件（另有清单本身）；全量回归覆盖无 test/cache 的生产加载、245个业务热模块和 Docker 模式五个 PM2 入口，模拟 Docker 源码上下文的根/strict 两项类型检查通过。未运行 Docker daemon 或真实浏览器回归，未部署线上。

此前浏览器响应适配批次在 Node.js 24.14.1 下，全仓兼容检查及 **322 个不同文件的 strict 检查通过**；新增三项合同/真实模块替换测试通过，修正测试注入后完整复跑 **1949 项通过、0 失败、0 跳过**。该批 strict include 为323条，原 GameBase.ts 重复一次，按去重统计；该批新增四个 strict 文件，各自无 any 参数、显式 any、推断为 any 的函数返回或局部变量，不据此称整个 client-web 已 strict。

此前浏览器响应适配批次 client-web 的 any 参数由69降至37，显式 any 由10降至4处，剩余集中于玩家面板适配器；共享热加载器和其他服务的未迁移边界仍在。四服务独立端口 HTTP/WS 启动检查通过；该批完整 CJS 生产清单12678个文件（另有清单本身），完整回归覆盖剔除 test/cache 后生产加载、245个业务热模块和 Docker 模式五个 PM2 入口。模拟 Docker 源码上下文剔除 test/cache 后的根/strict 两项类型检查通过；该检查不代表已运行 Docker daemon。

此前 client-web HTTP/worker 入口批次在 Node.js 24.14.1 下，全仓兼容检查及 318 个不同文件的 strict 检查通过；client-web 原100项测试和包含新应用热替换的32项定向回归通过，全量 **1946 项通过、0 失败、0 跳过**。该批 strict include 为319条，原 GameBase.ts 重复一次，文件数按去重统计。HTTP app/boot/hall-hot 因共享热加载器未迁移，尚未整链纳入strict；该批新增三个类型/字符串模块进入strict。

此前共享庄家批次首次全量结果为 1812 通过、1 失败、0 跳过：未修改的 test/game-server/games/mahjong/mahjong.test.ts 中“both modes of all families complete bot hands”随机对局用例在 finish 的 2500 次模拟 tick 后仍有活动手牌。该用例单独复跑通过，随后未改代码的全量复跑也全部通过；后续多批次亦通过。保留这条间歇性失败记录，尚未定位或修复其根因，不能将复跑通过称为该随机用例稳定性已解决。

此前百人21点批次首次全量为 1853 通过、1 失败、0 跳过：dragon-tiger.test.ts 中“Baccarat multi-room fallback”用例对两次真实时钟快照作整对象比较，countDown 偶发相差 1 毫秒。已在该测试固定 Date.now，保留全部原快照断言，不改业务倒计时；定向复查及全量复跑通过。此问题与上述麻将随机对局失败不同。

此前转盘批次首次全量为 1862 通过、1 失败、0 跳过：hot-entry-factory.test.ts 的真实转盘默认实例回收夹具在改写源码相对路径前未擦除类型，新增 typeof import 中的同名路径先被替换，运行时 TurntableGame 路径未替换。已改为先 stripTypeScriptTypes 再执行原路径替换，全部120次替换/实例回收断言保留，定向复查及全量复跑通过，本轮亦通过。生产热加载器及业务调用未改变。

此前 HTTP/worker 批次覆盖真实两个worker共用端口、异常补进程/统一退出、单进程/非法数量拒绝，以及真实应用热替换保留HTTP监听器和旧应用请求入口；版本/无版本资源路径、缓存/CORS及原static内容保持。原加载失败保留旧模块、热工厂回收、真实Redis/跨实例比赛等全量回归通过。四服务独立端口HTTP/WS启动检查通过。该批 CJS完整生产包清单12677个文件（另有清单本身），剔除test/cache后生产加载/245个业务模块/五个PM2入口检查通过；模拟Docker源码上下文的两项类型检查通过。

此前 HTTP/worker 批次 client-web 的 any 参数由91降至69，显式any由14降至10处；hall由227降至225个any参数，显式any由23降至22处。重新核对shared实际保持102个any参数及35处显式any，纠正此前按99/34的错误汇报。HTTP app/boot、hall/hot与scratch-multi-response无any参数/显式any/推断为any的函数返回或局部变量，但动态提供方内部与共享热加载器仍待迁移；本文件类型改进不意味着整个client-web已strict。剩余浏览器适配器、shared热加载器、主比赛控制器/编排和消息处理继续迁移。

本轮比赛支付批次首次全量为1934通过、1失败、0跳过：test/game-server/core/bairen-entry-types.test.ts 的百人德州热替换测试把 winningAreas 设为玩家区，却未同步随机产生的 winner。真实 hand.outcome 对 tie/board winner 仍返回玩家区退款，所以偶发余额为10000而非预期10100。已在该测试将百人德州 winner 明确设为与预设中奖区域一致的 player，保留原热替换、队列/对象身份、扣款/派彩次数和余额断言，不修改业务结算；定向复查和完整复跑通过。

本轮控制协议/开发支付批次首次全量为1938通过、2失败：hot-history.test.ts与hot-loader.test.ts的源码热替换压力子进程返回1，原断言原先只显示stderr或stdout，未同时呈现完整子进程诊断；已改为同时输出并保留全部行为断言。独立源码压力夹具和定向用例通过，首次失败的实际原因仍未确认。第二次默认并发全量为1939通过、1失败：真实RPC启动/关闭测试在Redis异步会话订阅尚未就绪时关闭，收到ioredis“Connection is closed”；测试现等待实际订阅连接ping确认后再执行关闭，不修改业务启动/关闭代码。定向复查后，4文件并发完整复跑 **1940通过、0失败、0跳过**，所有原行为断言保留。

本轮浏览器响应适配批次首次全量为1948通过、1失败、0跳过：test/shared/hot-client-responses.test.ts 按旧的无类型且固定空白的适配器函数签名注入测试标记，新增参数/返回类型被擦除后留下空白，原字符串替换未匹配。测试现按类型擦除后的签名匹配，并先断言注入目标存在，保留原新应用采用新适配器、旧应用沿用缓存和原资源不变的断言；不改生产热加载器或适配行为，定向四项回归通过。

比赛主编排批次首次默认并发全量为1997通过、1失败、0跳过：test/game-server/hundred-agent-routing.test.ts 首个用例在隔离 Redis 初始化租约时抛出“Game-server instance id is already owned: node-0”。主编排迁移未改变 Redis/租约或该测试夹具；独立复跑两项百人路由测试通过。首次租约占用的实际原因尚未确认，不能把复跑通过称为已解决其稳定性问题。

真实 Chrome 重复入场曾在先前迁移批次通过；本轮未重跑浏览器，未运行 Docker daemon 构建镜像或部署线上。static 原资源保持原格式，未修改其业务代码。
