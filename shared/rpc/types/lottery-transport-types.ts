import type { Metadata } from "@grpc/grpc-js";

export interface LotteryEndpointConfig {
  address?: unknown;
  agents?: Readonly<Record<string, PropertyKey | undefined>>;
  nodes?: Readonly<Partial<Record<PropertyKey, unknown>>>;
}
export type LotteryMethod =
  | "bet"
  | "prePay"
  | "renewReservation"
  | "settlement"
  | "getRoundFinanceState"
  | "cancelBet"
  | "getPoolControlDecision"
  | "getBalance"
  | "scratchAction";
/** Only the business code is validated by the transport. Economic fields and
 * JSON payloads belong to the original facade/game validation paths. */
export interface LotteryResponse {
  code: number;
  [field: string]: unknown;
}
export interface LotteryRpcError extends Error {
  code: number;
  status?: number;
  uncertain?: boolean;
}
export interface LotteryCallOptions {
  deadline: Date;
}
export type LotteryCallback = (
  error: LotteryRpcError | null | undefined,
  response?: unknown,
) => void;
export type LotteryUnaryArguments =
  | [request: unknown, options: LotteryCallOptions, callback: LotteryCallback]
  | [request: unknown, metadata: Metadata, options: LotteryCallOptions, callback: LotteryCallback];
export type LotteryUnaryMethod = (
  this: LotteryUnaryClient,
  ...args: LotteryUnaryArguments
) => unknown;
/** Generated gRPC methods are looked up dynamically; their callable shape is
 * interpreted at the existing client injection boundary. */
export interface LotteryUnaryClient {
  [method: string]: unknown;
  close?(): unknown;
}
export interface LotteryTransportOptions {
  timeoutMs?: number;
  metadata?: Metadata;
}
export type LotteryTransport = Record<
  LotteryMethod,
  (request: unknown) => Promise<LotteryResponse>
> & { close(): unknown };
