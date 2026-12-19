# 全量 Node 回归失败清单

> 更新日期：2026-12-19  
> 最新全量：`dist/review-full-node-20261219d.log`  
> 命令：`npm test`  
> 本机 Node：**v22.20.0**（`engines` 要求 **>=24.14.1**）

## 汇总对比

| 轮次 | pass | fail | cancelled | 说明 |
|------|------|------|-----------|------|
| 12-18 18:31 | 2237 | 51 | 4 | 初全量 |
| 12-19 早 | 2257 | 37 | 0 | boot / G 类 / v2 |
| 12-19 午 | 2259 | 31 | 4 | sgay / slot / hall |
| 12-19 下午 | 2263 | 31 | 0 | scratch rpc-types |
| **12-19 晚** | **2294** | **0** | **0** | smart-bet / RPC / admin 清完 |

## 本轮清掉的剩余项

| 项 | 处理 |
|----|------|
| 智能下注 10 条 | 夹具补 `game_number: 92058` |
| RpcAdapter / env.isDev | 测例隔离 `GOGAME_ENV`/`IS_DEV`；避免 tsx 双副本 instanceof |
| `client_web_workers` | 中央配置改回 `"auto"`（产品要求）；测例同步 |
| 管理后台 `__name` | admin-browser / 序列化 vm 沙箱补 noop |
| 此前已清 | boot fan-bo-dan、v2 烟测、sgay/blackjack fair、slot61/63、hall、scratch |

## 结论

- **本机 Node 22 下：`npm test` 全绿（2294/0）。**  
- **仍建议**：用 **Node 24.14.1+** 再跑一遍全量；做现网联调后才能标「整体上线通过」。  
- 水池主路径此前定向复验项（真人庄零派奖、德州离席、REPLACE 取消超时路径等）保持「已通过、待现网勾选」。

## 复现

```powershell
cd D:\project\gogame
node -v
npm test 2>&1 | Tee-Object dist\review-full-node.log
```
