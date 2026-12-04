import type { AgentId, UserId, Score, RoomConfig } from "../../types.ts";
import type { WireObject, WireValue } from "../../wire-value.ts";

export interface AuthResult {
  success: boolean;
  userId: UserId;
  isReEnter: boolean;
  message: string;
}

export interface LoginProfile {
  userId: UserId;
  userName: string;
  userIcon?: string | number;
  agentId: AgentId;
  topAgentId: AgentId;
  currency?: string | { symbol: string };
  walletAmount: Score;
}

export interface GatewayRpcService {
  authenticate(token: string, userId: UserId): Promise<AuthResult>;
  getLoginData(userId: UserId): Promise<LoginProfile>;
  validateToken(token: string, userId: UserId): Promise<boolean>;
}

export interface CommonRpcService {
  getBalance(userId: UserId, agentId: AgentId): Promise<Score>;
  debit(userId: UserId, amount: Score): { ok: boolean } | Promise<{ ok: boolean }>;
  credit(userId: UserId, amount: Score): { ok: boolean } | Promise<{ ok: boolean }>;
}

export interface LobbyRpcService {
  listRooms(): Promise<RoomConfig[]>;
  listMatches(): Promise<WireObject[]>;
  getMatch(id: number): Promise<WireObject | null>;
}

export type BusListener = (message: string) => void;
export interface BusRpcService {
  publish(channel: string, message: string): Promise<unknown>;
  subscribe(channel: string, listener: BusListener): (() => void) | void;
  close(): Promise<void> | void;
}

export type RpcResult<T extends WireValue> = { code: number; data: T; message?: string };
export const ModuleType = {
  gateway: "gateway",
  common: "common",
  lobby: "lobby",
  bus: "bus",
} as const;

export type ModuleTypeName = (typeof ModuleType)[keyof typeof ModuleType];
