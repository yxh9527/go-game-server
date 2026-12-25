# 测试

自动化测试集中在此，按业务和功能目录分组，不再混在 src 内。

使用 Node.js 24.14.1+。`npm run typecheck` 严格检查自有源码，并用 `test/tsconfig.json` 兼容检查测试；新增测试无需登记，不使用 `ts-nocheck` 绕过检查。`npm run check` 会依次类型检查和完整回归。

- 全量：`npm test`
- 服务：`npm test -- game-server`、`npm test -- hall`、`npm test -- match`、`npm test -- slots`
- hall 的客户端资源和浏览器响应适配：`npm test -- client-web`（保留 `test/client-web/` 测试目录，不是独立服务或 npm workspace）
- 共享模块：`npm test -- shared`
- 结构及生产隔离：`npm test -- structure`
- 浏览器退出回归：`node --import tsx test/browser/check-hall-return.ts <Chromium 可执行文件路径>`

测试启动器递归发现 *.test.ts，工作目录统一为仓库根目录。测试依赖 cache 的本地模拟实现和 static 的原始客户端资源。test/ 不进入生产包。
