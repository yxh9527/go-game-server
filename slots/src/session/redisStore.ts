import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Redis } from "ioredis";
import type { ServiceLogger } from "../../../shared/logger";
import type { ServiceConfig } from "../../../shared/types";
import {
  ROUND_LOCK_WAIT_MS,
  ROUND_SNAPSHOT_MS,
  type RoundStore,
  type RoundWork,
} from "../core/store";

const PREFIX = "gogame:slots:{rounds}:";
const DUE = PREFIX + "due";
const LEASE_MS = 30_000;

// 抢锁和读取同一时刻的局状态：数字 0 表示争用，空值表示已持锁但没有记录。
const ACQUIRE = `
if not redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) then return 0 end
return redis.call('GET', KEYS[2])`;

// 续期与释放都核对本次令牌；PEXPIRE 0 立即删除，不会释放后来者的锁。
const LEASE = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call('PEXPIRE', KEYS[1], ARGV[2])`;

// 未完成局使用不带 TTL 的 SET，覆盖上局快照时也要清掉旧过期时间。
const SAVE = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
if ARGV[3] == 'pending' then
  redis.call('ZADD', KEYS[3], ARGV[5], ARGV[2])
  redis.call('SET', KEYS[2], ARGV[4])
else
  redis.call('ZREM', KEYS[3], ARGV[2])
  if ARGV[3] == 'delete' then
    redis.call('DEL', KEYS[2])
  else
    redis.call('SET', KEYS[2], ARGV[4], 'PX', ARGV[5])
  end
end
return 1`;

/** 仅在锁被占用时短暂错峰重试，连接或命令错误直接交给调用方。 */
async function acquire(
  redis: Redis,
  lock: string,
  data: string,
  token: string,
): Promise<string | null> {
  const deadline = performance.now() + ROUND_LOCK_WAIT_MS;
  do {
    const value = await redis.eval(ACQUIRE, 2, lock, data, token, LEASE_MS);
    if (value === null) return null;
    if (typeof value === "string") return value;
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    await delay(Math.min(remaining, 15 + Math.random() * 20));
  } while (performance.now() < deadline);
  throw new Error("Slot round lock timed out");
}

/** 打开独立的局存储连接；不排队或重发断线时的旧写入，也不回退本机存储。 */
export async function createRedisStore(
  config: ServiceConfig,
  log: ServiceLogger,
): Promise<RoundStore & { redis: Redis }> {
  const [host, port] = (config.redis?.host[0] ?? "").split(":");
  if (!host) throw new Error("Slots Redis host required");
  const redis = new Redis({
    host,
    port: Number(port || 6379),
    username: config.redis?.user || undefined,
    password: config.redis?.pwd || undefined,
    lazyConnect: true,
    connectTimeout: 3000,
    commandTimeout: 3000,
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    maxRetriesPerRequest: 0,
  });
  // ioredis 的错误可附带原始命令和参数，不将令牌与局快照写入日志。
  redis.on("error", (error: Error) =>
    log.error("[slots] Redis 连接失败", new Error(error.message)),
  );
  try {
    await redis.connect();
  } catch (error) {
    redis.disconnect();
    throw error;
  }

  const renewals = new Set<NodeJS.Timeout>();
  return {
    redis,
    /** 持锁期间定时续租；每次提交都由 Redis 当场核对所有者，过期回调不得写入。 */
    async locked<T>(key: string, work: RoundWork<T>): Promise<T> {
      const lock = PREFIX + "lock:" + key;
      const data = PREFIX + "value:" + key;
      const token = randomUUID();
      const value = await acquire(redis, lock, data, token);
      let active = true;
      const renew = setInterval(async () => {
        try {
          if ((await redis.eval(LEASE, 1, lock, token, LEASE_MS)) !== 1) {
            active = false;
            clearInterval(renew);
          }
        } catch (error) {
          log.error(
            "[slots] 局锁续期失败",
            new Error(error instanceof Error ? error.message : String(error)),
          );
        }
      }, LEASE_MS / 3);
      renew.unref?.();
      renewals.add(renew);
      let released: unknown;
      let result: T;
      try {
        result = await work(value, async (next, dueAt) => {
          if (!active) throw new Error("Slot round lock lost");
          const mode = next === null ? "delete" : dueAt === undefined ? "snapshot" : "pending";
          const saved = await redis.eval(
            SAVE,
            3,
            lock,
            data,
            DUE,
            token,
            key,
            mode,
            next ?? "",
            dueAt ?? ROUND_SNAPSHOT_MS,
          );
          if (saved !== 1) throw new Error("Slot round lock lost");
        });
      } finally {
        active = false;
        clearInterval(renew);
        renewals.delete(renew);
        // 释放失败不得覆盖回调原有异常；回调成功时仍须拒绝已丢失租约的结果。
        released = await redis.eval(LEASE, 1, lock, token, 0).catch((error: Error) => {
          log.error("[slots] 局锁释放失败", new Error(error.message));
        });
      }
      if (released !== 1) throw new Error("Slot round lock lost");
      return result;
    },

    /** 跨实例只读检索到期身份，由持锁者保存下一状态时原子移动或移除索引。 */
    async due(now, limit) {
      if (limit <= 0) return [];
      return redis.zrangebyscore(DUE, "-inf", now, "LIMIT", 0, limit);
    },

    /** 停止续租并断开专用连接，异常中断的租约将由 Redis 自动回收。 */
    async close() {
      for (const timer of renewals) clearInterval(timer);
      renewals.clear();
      redis.disconnect();
    },
  };
}
