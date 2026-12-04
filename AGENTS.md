# gogame

后续开发必须以 `doc/开发规则.md` 为准则。实现 hall、game-server、match、管理后台或协议对接前先读该文档。与该文档冲突时以该文档为准。

hall、game-server、match 使用 TypeScript（Node.js 24.14.1+）。源码 .ts/.mts/.cts，生产编译成 .cjs；原版 static 资源保持原格式。比赛管理页面在 `D:\project\gogames\NewAdminclient`，管理 API 在 `D:\project\gogames\web-api`。表结构与默认数据在 `D:\project\gogames\app\tables\gogame`。服务进程常驻，不监听业务源码；代码随维护发布生效。
