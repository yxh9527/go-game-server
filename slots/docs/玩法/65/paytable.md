# 麻将胡了（Mahjong Ways）— 赔付表（Paytable，中文）

- 游戏 ID：65
- 中文名：麻将胡了
- 英文名：Mahjong Ways
- 语言：中文（zh）

![麻将胡了 中文赔付表页面](paytable.png)

## 赔付表内容

赔付表 符号赔付值 百搭符号 夺宝符号 5 100 4 60 3 15 5 80 4 40 3 10 5 60 4 20 3 8 5 40 4 15 3 6 5 20 4 10 3 4 5 20 4 10 3 4 5 10 4 5 3 2 5 10 4 5 3 2 百搭符号可替代除夺宝符号外的所有符号。

金色麻将符号只出现在第2，第3，和第4转轴上。

金色麻将符号 在任何旋转期间，第2、第3和/或第4上的某些符号（不包括百搭符号和夺宝符号）将可能显示为金色。

在新符号跌落后的每一轮旋转中，上一轮赢奖中所涉及的金色麻将符号将被转换为百搭符号。

奖金翻倍 在任何旋转期间，所有赢奖都将乘以卷轴上方所显示的乘数值，第一轮旋转以x1开始。

第一轮旋转中的任何赢奖都会使第二轮旋转的乘数递增到x2。

第二轮旋转中的任何赢奖都会使第三轮旋转的乘数递增到x3。

第三轮旋转中的任何赢奖都会使第四轮旋转（及以后）的乘数递增到x5。

免费旋转模式 当3个夺宝符号出现在卷轴的任意位置时，免费旋转模式将被触发并获得12次免费旋转。

每个额外的夺宝符号都将触发多2次的免费旋转。

免费旋转模式期间，卷轴上方的乘数将分别增加至x2、x4、x6和x10。

免费旋转可以被重复触发。

1,024路 中奖路奖金按照从最左至右卷轴的顺序派发。

中奖路的奖金计算方式是按照从卷轴的最左边到最右边，每个赢奖符号相邻的数目乘以该符号的中奖路数目。

参考以上例子: 1 x 3 x 2 = 6 赢奖符号的赔付是由该符号的赔付值乘以中奖路的数目所得。

5 500 4 100 3 10 本例中的总赢奖: 10 x 6 = 60 每轮游戏结束并发放奖金后，所有赢奖符号都将爆炸消除，让其上方的符号向下跌落以进行新一轮的旋转。

额外的中奖组合都将计入每次旋转的赢奖中，直到没有其他中奖组合。

所有赢奖以现金显示。

## 符号图片

以下符号图片取自中文版 Paytable 对应的本地游戏资源（CSS 精灵图裁切）。

| 图片 | 文件 | DOM 类名 | 说明 |
| --- | --- | --- | --- |
| <img src="symbols/01-wild.png" alt="01-wild.png" width="96"> | `01-wild.png` | `paytable_wild` | 百搭符号（Wild） |
| <img src="symbols/02-scatter.png" alt="02-scatter.png" width="96"> | `02-scatter.png` | `paytable_symbols scatter` | 夺宝符号（Scatter） |
| <img src="symbols/03-green.png" alt="03-green.png" width="96"> | `03-green.png` | `paytable_symbols green` | 游戏符号 |
| <img src="symbols/04-red.png" alt="04-red.png" width="96"> | `04-red.png` | `paytable_symbols red` | 游戏符号 |
| <img src="symbols/05-white.png" alt="05-white.png" width="96"> | `05-white.png` | `paytable_symbols white` | 游戏符号 |
| <img src="symbols/06-char8.png" alt="06-char8.png" width="96"> | `06-char8.png` | `paytable_symbols char8` | 游戏符号 |
| <img src="symbols/07-ball5.png" alt="07-ball5.png" width="96"> | `07-ball5.png` | `paytable_symbols ball5` | 游戏符号 |
| <img src="symbols/08-bamboo5.png" alt="08-bamboo5.png" width="96"> | `08-bamboo5.png` | `paytable_symbols bamboo5` | 游戏符号 |
| <img src="symbols/09-ball2.png" alt="09-ball2.png" width="96"> | `09-ball2.png` | `paytable_symbols ball2` | 游戏符号 |
| <img src="symbols/10-bamboo2.png" alt="10-bamboo2.png" width="96"> | `10-bamboo2.png` | `paytable_symbols bamboo2` | 游戏符号 |

