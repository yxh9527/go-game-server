# A 股量化研究与回测骨架

这是一个独立的本地演示项目，使用 Python 标准库。提供 CSV 日线导入、均线交叉回测、简易网页看板和交易记录导出。默认数据是合成数据，结果仅用于验证程序流程，不代表真实市场表现。

## 启动

要求 Python 3.10 或更高版本。在仓库根目录运行：

```powershell
python quant-a-share/app.py
```

浏览器打开 `http://127.0.0.1:8765`。看板会直接运行内置演示数据回测。

也可以从命令行运行：

```powershell
python quant-a-share/app.py backtest --csv quant-a-share/data/demo_daily.csv --symbol DEMO --cash 100000 --short-window 5 --long-window 20
```

行情 CSV 列名为 `date,open,high,low,close,volume`，日期格式 `YYYY-MM-DD`，按交易日升序排列。所有价格必须为正数，重复日期会被拒绝。

## 当前边界

- 只包含日线收盘价均线策略，不构成投资建议。
- 回测按次日开盘价成交，采用 100 股整手、T+1 卖出约束，并配置简化佣金、印花税和滑点。
- 没有停牌、涨跌停无法成交、复权、分红、真实行情校验、券商柜台、实盘交易或账户风控接入。
- 真实 A 股数据请使用有授权的数据源，核对复权口径、交易日历和证券状态。先用纸面交易和独立验证，再考虑任何实盘接口。
- 页面监听仅限 `127.0.0.1`。

## 目录

- `app.py`：HTTP 看板、CSV 校验、回测引擎和命令行入口。
- `data/demo_daily.csv`：明确标注为合成的演示日线数据。
- `static/index.html`：本地看板。
