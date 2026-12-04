import type { LoginProfile } from "./rpcTypes.ts";
import type { PanelStatisticsRecord } from "../../player-panel-types.ts";

export interface GatewayEnvelope {
  code?: unknown;
  message?: string;
}
export interface GatewayAuthResponse extends GatewayEnvelope {
  success?: unknown;
  userId?: unknown;
  isReEnter?: unknown;
}
/** String/icon/currency projections follow the protobuf/provider schema;
 * only the original identity fields are checked by this gateway. */
export interface GatewayLoginFields {
  userId?: unknown;
  agentId?: unknown;
  topAgentId?: unknown;
  userName?: string;
  userIcon?: LoginProfile["userIcon"];
  currency?: LoginProfile["currency"];
}
export interface GatewayLoginResponse extends GatewayEnvelope {
  profile?: GatewayLoginFields | null;
}
export interface GatewayTokenResponse extends GatewayEnvelope {
  valid?: unknown;
}
export interface GatewayRecordsQuery {
  userId?: unknown;
  symbol?: unknown;
  hash?: unknown;
  currency?: unknown;
  gameId?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  page?: unknown;
  size?: unknown;
}
export interface GatewayDetailQuery {
  recordId?: unknown;
  userId?: unknown;
  gameId?: unknown;
}
export interface GatewayRecordsResponse extends GatewayEnvelope {
  data?: unknown;
  total?: unknown;
}
export interface GatewayDetailResponse extends GatewayEnvelope {
  found?: unknown;
  data?: unknown;
}
export interface GatewayReportRecord extends PanelStatisticsRecord {
  detail?: PanelStatisticsRecord["detail"] & { replay?: unknown; [field: string]: unknown };
  [field: string]: unknown;
}
export interface GatewayReportReceipt {
  indexed?: unknown;
  durable?: unknown;
  stored?: unknown;
}
