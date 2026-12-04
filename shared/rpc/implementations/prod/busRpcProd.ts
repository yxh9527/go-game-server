import { prodDeps } from "./prodDeps.ts";
import { createCashCarryStore } from "../../cash-carry-store.ts";
import { createGameSessionStore } from "../../game-session-store.ts";
import { randomUUID } from "node:crypto";
import type { BusRpcService, BusListener } from "../../types/rpcTypes.ts";
import type { BusRedis, RedisSubscriber, BusHandlers } from "../../types/bus-prod-types.ts";

export class BusRpcProd implements BusRpcService {
  declare redis: BusRedis | null;
  declare cashCarry: ReturnType<typeof createCashCarryStore>;
  declare gameSessions: ReturnType<typeof createGameSessionStore>;
  declare sub: RedisSubscriber | undefined;
  declare handlers: BusHandlers;

  constructor() {
    this.redis = prodDeps.redis;
    this.cashCarry = createCashCarryStore(this.redis);
    this.gameSessions = createGameSessionStore({
      redis: this.redis,
      instanceId: randomUUID(),
      required: true,
    });
    this.sub = this.redis?.duplicate?.();
    this.handlers = new Map<string, BusListener[]>();
    this.sub?.on("message", (channel, message) => {
      for (const fn of this.handlers.get(channel) || []) {
        fn(message);
      }
    });
  }

  async publish(channel: string, payload: string) {
    if (!this.redis) {
      return;
    }
    await this.redis.publish(channel, payload);
  }

  async getCache(key: unknown) {
    return this.redis ? this.redis.get(String(key)) : null;
  }

  async setCache(key: unknown, value: unknown, ttlSeconds: unknown) {
    if (!this.redis) return false;
    const ttl = Math.max(1, Math.floor(Number(ttlSeconds) || 1));
    await this.redis.set(String(key), String(value), "EX", ttl);
    return true;
  }

  subscribe(channel: string, fn: BusListener) {
    const list = this.handlers.get(channel) || [];
    list.push(fn);
    this.handlers.set(channel, list);
    this.sub?.subscribe(channel);
  }

  async close() {
    await this.gameSessions.close();
    this.sub?.disconnect();
  }
}
