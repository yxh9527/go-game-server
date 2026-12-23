export interface SlotIdentity {
  userId: number;
  agentId: number;
  currencyType: string;
  gameId: number;
}

export interface SlotUser extends SlotIdentity {
  account: string;
  cents: number;
}

/** 客户端整局注单，金额为展示单位，时间为毫秒。 */
export interface SlotRecord {
  tid: string;
  gid: number;
  cc: string;
  gtba: number;
  gtwa: number;
  gtwla: number;
  bt: number;
  ge: number[];
  mgcc: number;
  fscc: number;
  bd: { tid: string; bt: number; tba: number; twla: number; bl: number; gd: unknown }[];
}

/** 金额为分。paid 扣原注并预占后续最大派彩；settle 只派剩余奖金并释放差额。 */
export interface SlotBet extends SlotIdentity {
  account: string;
  roundId: string;
  phase: "paid" | "settle";
  complete: boolean;
  debit: number;
  payout: number;
  reserve: number;
  refund: number;
  record: SlotRecord;
}

export interface SlotQuery extends SlotIdentity {
  from: number;
  to: number;
  page: number;
  size: number;
}

export class SlotRpcError extends Error {}

/** 同一时间窗内的全部已结清注单，金额为整数分，不受列表分页影响。 */
export interface SlotSummary {
  count: number;
  debit: number;
  payout: number;
  lastId: string;
  lastTime: number;
}

export interface SlotsRpc {
  getUser(token: string, gameId: number): Promise<SlotUser>;
  /** false 仅表示奖池明确拒绝且未扣款。 */
  doSlotbet(bet: SlotBet): Promise<false | { cents: number }>;
  /** undefined 只表示权威端确认不存在；状态未知时必须抛错。 */
  confirmSlotbet(bet: SlotBet): Promise<false | { cents: number } | undefined>;
  history(query: SlotQuery): Promise<SlotRecord[]>;
  summary(query: SlotQuery): Promise<SlotSummary>;
}
