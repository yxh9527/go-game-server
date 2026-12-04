export type DataCenterMethod =
  | "authenticate"
  | "getLoginData"
  | "validateToken"
  | "getPlayer"
  | "getRecords"
  | "getRecordDetail"
  | "getGameList"
  | "getValue"
  | "setValue"
  | "updatePlayerAvatarAndGender"
  | "userLock"
  | "userUnLock"
  | "getSesson";
export interface DataCenterRpcError extends Error {
  code: number;
  status?: number;
}
export interface DataCenterCallOptions {
  deadline: Date;
}
export type DataCenterCallback = (
  error: DataCenterRpcError | null | undefined,
  response?: unknown,
) => void;
export type DataCenterUnaryMethod = (
  this: DataCenterUnaryClient,
  request: unknown,
  options: DataCenterCallOptions,
  callback: DataCenterCallback,
) => unknown;
export interface DataCenterUnaryClient {
  [method: string]: unknown;
  close?(): unknown;
}
export interface DataCenterTransportOptions {
  timeoutMs?: number;
}
/** T is a caller/provider contract. This transport only checks response
 * presence; business codes and payload fields retain their existing guards. */
export type DataCenterTransport = Record<
  DataCenterMethod,
  <T = unknown>(request: unknown) => Promise<T>
> & { close(): unknown };
export interface DataCenterCached {
  key: string;
  transport: DataCenterTransport;
}
export interface DataCenterOpening {
  key: string;
  promise: Promise<DataCenterTransport>;
}
