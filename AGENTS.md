# gogame

后续开发必须以 `doc/开发规则.md` 为准则。实现 hall、game-server、match、管理后台或协议对接前先读该文档。与该文档冲突时以该文档为准。

hall、game-server、match 使用 TypeScript（Node.js 24.14.1+）。源码统一 `.ts`；原版 static 资源保持原格式。比赛管理页面在 `D:\project\gogames\NewAdminclient`，管理 API 在 `D:\project\gogames\web-api`。表结构与默认数据在 `D:\project\gogames\app\tables\gogame`。服务进程常驻，不监听业务源码。

## 生产构建与 Docker

- `npm run build:prod` 生成 `.jsc` 服务模块与运行时。原版 `static/` 保持原格式；其余目录不保留 `.js`，唯一的 `.cjs` 是可编辑的 PM2 配置 `ecosystem.config.cjs`。`npm run build:prodJs` 生成纯 CommonJS `.js`，不生成 `.jsc`。两者都输出到 `dist/production/`，不包含 `scripts/` 或 `docker/`；Docker 工具只随镜像交付。
- Docker 默认 `docker compose build hall` 构建 JSC；改为纯 JS 时用 `docker compose build --build-arg GOGAME_SERVER_FORMAT=js hall`。
- `GOGAME_SERVER_FORMAT` 只控制 Docker 构建格式。运行时 `ecosystem.config.cjs` 按挂载包的 `shared/cjs-manifest.json` 选择 `boot.jsc` 或 `boot.js`；发布包的服务目录和 `shared/` 必须配套。`bytenode` 是 npm 生产依赖，不需要 Docker 插件；JSC 要求构建与运行的 Node.js、V8、系统和架构一致。详见 `doc/Docker部署.md`。
- 生产的动态 `import()` 接入 `global.importEx`，按调用文件解析并复用同一份模块实例。可传入 `GOGAME_IMPORT_WATCH_ROOT` 监听当前包的 `shared/` 清单模块（排除 `static/`）；仅记日志，不重载。
- 生产的兼容业务包通过 `GOGAME_GAME_RELEASES` 发布：Hall/Web 按 HTTP 请求，Match 和比赛桌按整场比赛，普通现金桌和百人桌按已结清的局，Slot 按 spin。常驻状态和外部资金合同不随指针切换。见 `doc/部署文档.md` 第 10 节。
