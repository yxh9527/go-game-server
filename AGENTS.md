# gogame

后续开发必须以 `doc/开发规则.md` 为准则。实现 hall、game-server、match、管理后台或协议对接前先读该文档。与该文档冲突时以该文档为准。

hall、game-server、match 使用 TypeScript（Node.js 24.14.1+）。源码统一 `.ts`；原版 static 资源保持原格式。比赛管理页面在 `D:\project\gogames\NewAdminclient`，管理 API 在 `D:\project\gogames\web-api`。表结构与默认数据在 `D:\project\gogames\app\tables\gogame`。服务进程常驻，不监听业务源码。

## 业务日志

每个业务进程在启动入口调用一次 `shared/logger.ts` 的 `createServiceLogger`，传入服务名（`hall`、`game-server`、`match` 或 `client-web`）。将返回的 `log` 注入业务模块；已有 `runtime.log` 就直接使用，不要在请求、房间或热更新模块中另建连接。以下以 `hall/src/boot.ts` 的导入路径为例：

```ts
import { createServiceLogger } from "../../shared/logger";

const { log, close: closeLog } = createServiceLogger("hall");
log.info("大厅开始接收请求");
// 在已有的正常停服流程中，业务收尾完成后、退出前执行：
await closeLog();
```

- `log.debug/info/warn/error/log` 使用与 `console` 相同的参数，同时输出到本地控制台和收集器。记录错误时传入 `Error`，不要记录令牌、密码或完整凭证。收集器自己的日志直写本地，不通过公共 logger 回连自身。
- 多实例游戏服用 `createServiceLogger("game-server", config.game_server_instance_id)`，不要仅用 PID 区分容器。正常停服等待 `close()`；游戏服丢失租约或发生不可恢复异常时，先同步写 stderr 再退出，不为等待远程日志而继续处理游戏请求。
- 收集地址默认 `ws://127.0.0.1:9703`，跨主机用 `LOG_SERVER_URL` 指定，只在可信内网开放。断线后自动重连。每个业务进程最多缓存 10 万条、100 MiB 的待发日志；先到任一上限就丢最旧记录。单条超过 8 MiB 则只丢该条。日志不保证送达，不能替代账本、审计或事务确认。
- 开发用 `npm run dev`，生产包用 `npm start`，都先等 `logServer` 就绪。默认 `logs/` 与 `logServer/` 同级：`main.log` 是汇总日志，`error.log` 额外保存 error/fatal，`log.log` 是收集器自身日志。

## 生产构建与 Docker

- `npm run build:prod` 生成 `.jsc` 服务模块与运行时。原版 `static/` 保持原格式；其余目录不保留 `.js`，唯一的 `.cjs` 是可编辑的 PM2 配置 `ecosystem.config.cjs`。`npm run build:prodJs` 生成纯 CommonJS `.js`，不生成 `.jsc`。两者都输出到 `dist/production/`，不包含 `scripts/` 或 `docker/`；Docker 工具只随镜像交付。
- Docker 默认 `docker compose build hall` 构建 JSC；改为纯 JS 时用 `docker compose build --build-arg GOGAME_SERVER_FORMAT=js hall`。
- `GOGAME_SERVER_FORMAT` 只控制 Docker 构建格式。运行时 `ecosystem.config.cjs` 按挂载包的 `shared/cjs-manifest.json` 选择 `boot.jsc` 或 `boot.js`；发布包的服务目录和 `shared/` 必须配套。`bytenode` 是 npm 生产依赖，不需要 Docker 插件；JSC 要求构建与运行的 Node.js、V8、系统和架构一致。详见 `doc/Docker部署.md`。
- 生产的动态 `import()` 接入 `global.importEx`，按调用文件解析并复用同一份模块实例。开发模式不启用产物热加载。
- 生产兼容业务按原路径覆盖 JS/JSC，`shared/hot-import.ts` 监听文件变化并防抖，正常请求只读内存。Hall/Web 按 HTTP 请求，Slot 按 spin，普通现金桌和百人桌按已结清的局，比赛桌在全桌结算检查点由各服独立绑定下一手玩法，不比较跨服代码版本；Match 报名、排名和派奖仍按整场固定。常驻状态和外部资金合同不随热更新切换。见 `doc/部署文档.md` 第 10 节。
