# 玩法资料（中文 Paytable / Rules）

按游戏 ID 分目录整理中文版 Paytable（赔付表）和 Rules（游戏规则）。
每个目录包含：

- `paytable.md`：中文赔付表文字整理，并附页面截图 `paytable.png`
- `rules.md`：中文游戏规则文字整理，并附页面截图 `rules.png`
- `protocol.md`：游戏协议（请求/响应/子消息字段表与 testData 核对），由 `pg-slot-proto` 导出技能从 `static/client/slots` 生成；24、60 是 legacy `/v2/Spin` JSON 客户端，无 protobuf 定义，文档由 `webcrack` 解混淆模块整理
- `select.md`（仅 67 / 84 / 85）：手动选择特殊玩法的触发条件、请求字段与可选值说明

文字与截图均取自各游戏本地换皮后的中文页面实际加载内容。
每个游戏的 `paytable.md` 还内嵌该游戏 Paytable 中每个符号的图片，原图位于 `symbols/` 目录。

| 游戏 ID | 中文名 | 英文名 | 文档 |
| --- | --- | --- | --- |
| 24 | 旺旺旺 | Win Win Won | [赔付表](24/paytable.md) · [规则](24/rules.md) · [协议](24/protocol.md) |
| 48 | 双囍临门 | Double Fortune | [赔付表](48/paytable.md) · [规则](48/rules.md) · [协议](48/protocol.md) |
| 54 | 赏金船长 | Captain's Bounty | [赔付表](54/paytable.md) · [规则](54/rules.md) · [协议](54/protocol.md) |
| 60 | 爱尔兰精灵 | Leprechaun Riches | [赔付表](60/paytable.md) · [规则](60/rules.md) · [协议](60/protocol.md) |
| 65 | 麻将胡了 | Mahjong Ways | [赔付表](65/paytable.md) · [规则](65/rules.md) · [协议](65/protocol.md) |
| 67 | 少林足球 | Shaolin Soccer | [赔付表](67/paytable.md) · [规则](67/rules.md) · [选择](67/select.md) · [协议](67/protocol.md) |
| 68 | 鼠鼠福福 | Fortune Mouse | [赔付表](68/paytable.md) · [规则](68/rules.md) · [协议](68/protocol.md) |
| 74 | 麻将胡了2 | Mahjong Ways 2 | [赔付表](74/paytable.md) · [规则](74/rules.md) · [协议](74/protocol.md) |
| 75 | 福运象财神 | Ganesha Fortune | [赔付表](75/paytable.md) · [规则](75/rules.md) · [协议](75/protocol.md) |
| 84 | 赏金女王 | Queen of Bounty | [赔付表](84/paytable.md) · [规则](84/rules.md) · [选择](84/select.md) · [协议](84/protocol.md) |
| 85 | 阿拉丁神灯 | Genie's 3 Wishes | [赔付表](85/paytable.md) · [规则](85/rules.md) · [选择](85/select.md) · [协议](85/protocol.md) |
| 87 | 寻宝黄金城 | Treasures of Aztec | [赔付表](87/paytable.md) · [规则](87/rules.md) · [协议](87/protocol.md) |
| 89 | 招财喵 | Lucky Neko | [赔付表](89/paytable.md) · [规则](89/rules.md) · [协议](89/protocol.md) |
| 98 | 十倍金牛 | Fortune Ox | [赔付表](98/paytable.md) · [规则](98/rules.md) · [协议](98/protocol.md) |
| 104 | 亡灵大盗 | Wild Bandito | [赔付表](104/paytable.md) · [规则](104/rules.md) · [协议](104/protocol.md) |
| 106 | 麒麟送宝 | Ways of the Qilin | [赔付表](106/paytable.md) · [规则](106/rules.md) · [协议](106/protocol.md) |
| 117 | 夜醉佳人 | Cocktail Nights | [赔付表](117/paytable.md) · [规则](117/rules.md) · [协议](117/protocol.md) |
| 127 | 极速赢家 | Speed Winner | [赔付表](127/paytable.md) · [规则](127/rules.md) · [协议](127/protocol.md) |
| 135 | 赏金大对决 | Wild Bounty Showdown | [赔付表](135/paytable.md) · [规则](135/rules.md) · [协议](135/protocol.md) |
| 1312883 | 黄金摇钱树 | Prosperity Fortune Tree | [赔付表](1312883/paytable.md) · [规则](1312883/rules.md) · [协议](1312883/protocol.md) |
| 1451122 | 寻龙探宝 2 | Dragon Hatch 2 | [赔付表](1451122/paytable.md) · [规则](1451122/rules.md) · [协议](1451122/protocol.md) |
| 1508783 | 猿宇宙#3258 | Wild Ape #3258 | [赔付表](1508783/paytable.md) · [规则](1508783/rules.md) · [协议](1508783/protocol.md) |
| 1543462 | 金钱兔 | Fortune Rabbit | [赔付表](1543462/paytable.md) · [规则](1543462/rules.md) · [协议](1543462/protocol.md) |
| 1623475 | 阿努比斯 | Anubis Wrath | [赔付表](1623475/paytable.md) · [规则](1623475/rules.md) · [协议](1623475/protocol.md) |
| 1695365 | 金龙送宝 | Fortune Dragon | [赔付表](1695365/paytable.md) · [规则](1695365/rules.md) · [协议](1695365/protocol.md) |
| 1879752 | 金蛇招财 | Fortune Snake | [赔付表](1879752/paytable.md) · [规则](1879752/rules.md) · [协议](1879752/protocol.md) |
