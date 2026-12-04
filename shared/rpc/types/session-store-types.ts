import type { EventEmitter } from "node:events";
import type { SessionRedis, RedisSubscriber } from "./bus-prod-types.ts";

export interface LeaseAccount {
  agentId?: number;
  userId?: number;
  currency?: string;
}
export interface CashLeaseInput {
  token?: unknown;
  tableKey?: unknown;
  amount?: unknown;
  revision?: unknown;
}
/** Existing Redis/Lua record contract; parsing does not validate every field. */
export interface CashLeaseRecord {
  token: string;
  tableKey: string;
  amount: number;
  revision: number;
  userId?: number;
  agentId?: number;
  currency?: string;
  ttlMs?: number;
  expiresAt?: number;
}
export interface LeaseSession extends LeaseAccount {
  socketId?: string;
  loginId?: string;
  roomId?: number;
  gameId?: string;
  roomType?: number;
  inRoom?: boolean;
  hasJoined?: boolean;
}
export interface SessionClaimOptions {
  identity?: unknown;
  allowPair?: boolean;
  requirePair?: boolean;
  attempt?: number;
}
export interface SessionInput extends SessionClaimOptions {
  instanceId?: string;
  socketId?: string;
  loginId?: string;
  hasJoined?: boolean;
  roomId?: number;
  gameId?: string;
  roomType?: number;
  inRoom?: boolean;
}
export interface SessionPeer extends SessionInput {
  role: "primary" | "hundred";
  generation?: number;
}
export interface SessionRecord {
  loginId?: string;
  generation: number;
  primary: SessionPeer;
  paired: SessionPeer[];
  expiresAt: number;
}
export interface SessionBackend {
  records: Map<string, SessionRecord>;
  sequences: Map<string, number>;
  tails: Map<string, Promise<void>>;
  events: EventEmitter;
  subscriber?: RedisSubscriber;
}
export interface SessionStoreOptions {
  redis?: SessionRedis | null;
  backend?: SessionBackend;
  instanceId?: string;
  ttlMs?: number;
  required?: boolean;
}
export interface SessionClaimResult {
  ok: boolean;
  loginId?: string;
  generation?: number;
  role?: "primary" | "hundred";
  revokedLoginId?: string;
  stale?: boolean;
  auxiliaryAbsent?: boolean;
}
/** Memory uses booleans; Redis Lua returns numeric flags, preserved as before. */
export type SessionFlag = boolean | number | null;
export interface SessionRevocation {
  event: "revoke";
  loginId?: string;
  reason: "replaced" | "primary-closed";
}
