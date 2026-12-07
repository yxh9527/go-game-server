# open-api 登录凭证传递

2026-12-07。以 open-api 签发的会话凭证为准。

- open-api 从当前游戏的 `gp_game` 记录读取 `clientGameType` 和 `roomType`，生成 `/<clientGameType>/<roomType>/?userId=...&userToken=...&openId=...&isOb=false&v=2.0.1279`。`userToken` 使用签发的会话凭证，`openId` 使用同一玩家的 ID。后台的游戏客户端地址填大厅根地址，例如 `http://8.217.56.130:10030`，路径由 open-api 添加。
- 两个字段都需要填写正整数。缺少任意字段时 open-api 在签发会话前返回配置错误。
- Hall 保留登录链接的两个路径段，原版客户端按其目录解析房间类型。红中血流在 `gp_game` 配为 `26/30` 时，浏览器打开 `/26/30/` 就会显示红中血流大厅。在 `gp_game` 配为 `30/30` 时链接为 `/30/30/`。
- hall 将非空 token 原值映射到原客户端读取的 userToken；若两字段冲突，token 优先。
- 原 token 参数保留，使用 URLSearchParams 编解码，不手工拼接或改变凭证中的特殊字符。
- `/game`、带版本入口及直接大厅入口统一处理凭证。直接大厅入口存在冲突时先重定向到相同游戏路径，再输出页面。
- 只有 userToken 的既有链接继续兼容。该映射只解决参数传递，不能代替服务端鉴权，也不保证不同凭证来源实际有效。

验证：真实本机 HTTP 跳转覆盖三入口，最终均返回页面且无重定向循环；单位测试覆盖缺失别名、dev／旧别名、特殊字符及幂等转换。没有修改 open-api 签发逻辑、测试注资、生产配置或重启服务。

大厅／热更新专项11项、Node全量1625项通过，分别见 cache/open-api-token-scoped.log 和 cache/open-api-token-full-node.log。重新运行玩家流程审计脚本，loginMismatch=false；其余未修问题仍照常记录，不因本项通过而关闭。
