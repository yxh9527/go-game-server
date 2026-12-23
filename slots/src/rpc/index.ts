import type { ServiceLogger } from "../../../shared/logger";
import type { ServiceConfig } from "../../../shared/types";
import { loadEnv } from "../../../shared/rpc/env";
import { setProdDeps } from "../../../shared/rpc/implementations/prod/prodDeps";
import { closeDataCenterClient } from "../../../shared/rpc/utils/dataCenterGrpc";
import { closeLotteryClients } from "../../../shared/rpc/utils/lotteryGrpc";
import { closeGogameStorageClient } from "../../../shared/rpc/utils/gogameStorageGrpc";
import { createRedisStore } from "../session/redisStore";
import type { RoundRuntime } from "../session/rounds";
import { SlotsRpcDev } from "./dev";
import { SlotsRpcProd } from "./prod";

/** 仅在常驻启动入口创建。PG 自己选择钱包，不初始化大厅、房间或订阅。 */
export async function openSlots(
  config: ServiceConfig,
  dev: boolean,
  log: ServiceLogger,
): Promise<RoundRuntime> {
  if (dev) {
    // cache 在正式包中不存在，不能静态导入。
    const [{ demoWallet }, { MemoryStore }] = await Promise.all([
      import("../../../cache/slots/session"),
      import("../../../cache/slots/memoryStore"),
    ]);
    return { log, rpc: new SlotsRpcDev(demoWallet), store: new MemoryStore(), paidEnabled: true };
  }
  if (config.env !== "prod" || config.wallet?.mode !== "online" || !config.data_center_token)
    throw new Error("Slots production requires online RPC configuration");
  loadEnv(config);
  const store = await createRedisStore(config, log);
  setProdDeps({ redis: store.redis });
  return { log, rpc: new SlotsRpcProd(), store, paidEnabled: config.slots_paid_enabled === true };
}

/** 等所有 HTTP 与超时结算退出后再断开 RPC 及共享 Redis。 */
export async function closeSlots(runtime: RoundRuntime) {
  closeDataCenterClient();
  closeGogameStorageClient();
  await closeLotteryClients();
  setProdDeps({ redis: null });
  await runtime.store.close();
}
