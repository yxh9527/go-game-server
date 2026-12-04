import type { BusListener } from "./rpcTypes.ts";

export interface RedisSubscriber {
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  subscribe(channel: string): unknown;
  disconnect(): unknown;
}
export interface BusRedisSet {
  (key: string, value: string, expiry: "EX", seconds: number): Promise<unknown>;
  (
    key: string,
    value: string,
    expiry: "PX",
    milliseconds: number,
    condition: "NX",
  ): Promise<unknown>;
}
export interface SessionRedis {
  eval?(script: string, keyCount: number, ...args: (string | number)[]): Promise<unknown>;
  set?: BusRedisSet;
  incr?(key: string): Promise<unknown>;
  publish?(channel: string, message: string): unknown;
  duplicate?(): RedisSubscriber;
}
export interface BusRedis extends SessionRedis {
  scan?(
    cursor: string,
    match: "MATCH",
    pattern: string,
    count: "COUNT",
    size: number,
  ): Promise<[string, string[]]>;
  get(key: string): Promise<string | null>;
  set: BusRedisSet;
  publish(channel: string, message: string): unknown;
  disconnect?(): unknown;
}
export interface ProductionDependencies {
  redis: BusRedis | null;
}
export type BusHandlers = Map<string, BusListener[]>;
