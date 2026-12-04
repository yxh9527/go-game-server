# 测试

全部自动化测试集中在此，目录对应业务服务，不再混在 src 内。

使用 Node.js 24.14.1+。源码、测试和工具为 TypeScript，先运行 npm run typecheck；npm run check 会依次类型检查和完整回归。当前动态游戏/测试替身采用渐进类型，不使用 ts-nocheck 绕过检查。

- 全量：npm test
- 某服务：npm test --workspace=game-server（hall、match、client-web 同理）
- 结构及生产隔离：`npm test -- structure`
- 浏览器退出回归：`node --import tsx test/browser/check-hall-return.ts <Chromium 可执行文件路径>`

测试启动器递归发现 *.test.ts，工作目录统一为仓库根目录。测试依赖 cache 的本地模拟实现和 static 的原始客户端资源。test/ 不进入生产包。
