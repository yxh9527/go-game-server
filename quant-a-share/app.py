from __future__ import annotations

import argparse
import csv
import json
import math
import sys
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse


ROOT = Path(__file__).resolve().parent
DEFAULT_CSV = ROOT / "data" / "demo_daily.csv"
STATIC = ROOT / "static" / "index.html"


def load_bars(path: Path, symbol: str = "DEMO") -> list[dict]:
    required = {"date", "open", "high", "low", "close", "volume"}
    bars: list[dict] = []
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        if not reader.fieldnames or not required.issubset(set(reader.fieldnames)):
            raise ValueError("CSV 必须包含 date,open,high,low,close,volume 列")
        for row_number, row in enumerate(reader, start=2):
            try:
                day = date.fromisoformat(row["date"].strip())
                bar = {"date": day.isoformat(), "symbol": symbol}
                for field in ("open", "high", "low", "close", "volume"):
                    value = float(row[field])
                    if not math.isfinite(value) or value < 0 or (field != "volume" and value <= 0):
                        raise ValueError(f"{field} 数值无效")
                    bar[field] = value
                if bar["high"] < max(bar["open"], bar["close"], bar["low"]):
                    raise ValueError("high 小于 OHLC 价格")
                if bar["low"] > min(bar["open"], bar["close"], bar["high"]):
                    raise ValueError("low 大于 OHLC 价格")
                bars.append(bar)
            except (ValueError, TypeError) as error:
                raise ValueError(f"第 {row_number} 行无效：{error}") from error
    if not bars:
        raise ValueError("CSV 没有行情数据")
    if any(bars[i]["date"] >= bars[i + 1]["date"] for i in range(len(bars) - 1)):
        raise ValueError("日期必须严格升序，且不能重复")
    return bars


def sma(values: list[float], end: int, window: int) -> float | None:
    if end + 1 < window:
        return None
    return sum(values[end - window + 1 : end + 1]) / window


def backtest(bars: list[dict], cash: float = 100_000, short_window: int = 5,
             long_window: int = 20, commission_rate: float = 0.0003,
             stamp_duty_rate: float = 0.0005, slippage_rate: float = 0.001) -> dict:
    if cash <= 0 or short_window < 2 or long_window <= short_window:
        raise ValueError("参数需满足 cash > 0，且 2 <= short_window < long_window")
    closes = [bar["close"] for bar in bars]
    holding = 0
    buy_day_index = -1
    equity = cash
    trades: list[dict] = []
    curve: list[dict] = []
    previous_signal = False

    for i, bar in enumerate(bars):
        fast = sma(closes, i, short_window)
        slow = sma(closes, i, long_window)
        signal = fast is not None and slow is not None and fast > slow
        # 信号在收盘后生成，最早于下一交易日开盘成交，避免使用未来价格。
        if i + 1 < len(bars) and fast is not None and slow is not None and signal != previous_signal:
            next_bar = bars[i + 1]
            if signal and holding == 0:
                execution = next_bar["open"] * (1 + slippage_rate)
                shares = int(equity / (execution * (1 + commission_rate)) / 100) * 100
                if shares:
                    cost = shares * execution
                    fee = cost * commission_rate
                    equity -= cost + fee
                    holding = shares
                    buy_day_index = i + 1
                    trades.append({"date": next_bar["date"], "side": "BUY", "price": round(execution, 4),
                                   "shares": shares, "fee": round(fee, 2), "reason": "SMA 金叉"})
            elif not signal and holding > 0 and i + 1 > buy_day_index:
                execution = next_bar["open"] * (1 - slippage_rate)
                gross = holding * execution
                fee = gross * commission_rate
                tax = gross * stamp_duty_rate
                equity += gross - fee - tax
                trades.append({"date": next_bar["date"], "side": "SELL", "price": round(execution, 4),
                               "shares": holding, "fee": round(fee + tax, 2), "reason": "SMA 死叉"})
                holding = 0
                buy_day_index = -1
        previous_signal = signal
        curve.append({"date": bar["date"], "equity": round(equity + holding * bar["close"], 2),
                      "close": bar["close"], "fast": round(fast, 4) if fast is not None else None,
                      "slow": round(slow, 4) if slow is not None else None})

    final_value = equity + holding * bars[-1]["close"]
    peak = float(cash)
    max_drawdown = 0.0
    for point in curve:
        peak = max(peak, point["equity"])
        if peak:
            max_drawdown = max(max_drawdown, (peak - point["equity"]) / peak)
    completed = sum(1 for trade in trades if trade["side"] == "SELL")
    return {"symbol": bars[0]["symbol"], "start": bars[0]["date"], "end": bars[-1]["date"],
            "bars": len(bars), "initial_cash": round(cash, 2), "final_equity": round(final_value, 2),
            "return_pct": round((final_value / cash - 1) * 100, 2), "max_drawdown_pct": round(max_drawdown * 100, 2),
            "completed_round_trips": completed, "open_shares": holding, "trades": trades, "curve": curve}


def run_http(host: str = "127.0.0.1", port: int = 8765) -> None:
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            if parsed.path == "/api/health":
                self.send_json({"ok": True, "mode": "paper-backtest-only"})
                return
            if parsed.path == "/api/backtest":
                query = parse_qs(parsed.query)
                try:
                    bars = load_bars(DEFAULT_CSV, query.get("symbol", ["DEMO"])[0])
                    result = backtest(bars, float(query.get("cash", ["100000"])[0]),
                                      int(query.get("short", ["5"])[0]), int(query.get("long", ["20"])[0]))
                    self.send_json(result)
                except (ValueError, OSError) as error:
                    self.send_json({"error": str(error)}, 400)
                return
            if parsed.path in ("/", "/index.html"):
                payload = STATIC.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return
            self.send_json({"error": "not found"}, 404)

        def send_json(self, body: dict, status: int = 200) -> None:
            payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, fmt: str, *args: object) -> None:
            print(f"[{self.log_date_time_string()}] {fmt % args}")

    server = ThreadingHTTPServer((host, port), Handler)
    print(f"A 股量化演示看板已启动：http://{host}:{port}（仅本机，回测模式）")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n服务已停止")
    finally:
        server.server_close()


def main() -> int:
    parser = argparse.ArgumentParser(description="A 股日线量化研究与模拟回测骨架")
    sub = parser.add_subparsers(dest="command")
    bt = sub.add_parser("backtest", help="运行 CSV 日线回测")
    bt.add_argument("--csv", type=Path, default=DEFAULT_CSV)
    bt.add_argument("--symbol", default="DEMO")
    bt.add_argument("--cash", type=float, default=100_000)
    bt.add_argument("--short-window", type=int, default=5)
    bt.add_argument("--long-window", type=int, default=20)
    args = parser.parse_args()
    if args.command == "backtest":
        try:
            print(json.dumps(backtest(load_bars(args.csv, args.symbol), args.cash, args.short_window,
                                      args.long_window), ensure_ascii=False, indent=2))
            return 0
        except (ValueError, OSError) as error:
            print(f"回测失败：{error}", file=sys.stderr)
            return 2
    run_http()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
