import type { RoomState } from "../../../shared/types.ts";
import type { GameSend } from "./game-types.ts";
import type { HundredBet } from "./hundred-types.ts";
import type { WalletSession, CarryMember } from "../wallet/types.ts";
import type { AuthorityTable } from "../wallet/authority-types.ts";
import type { CardBankerSettlement } from "./hundred-card-payout-types.ts";

export type HundredBankerType = 1 | 2;
export interface HundredBankerChange {
  amount?: number;
  maxWinLoseAmount?: number;
  bankerCount?: number;
}
export interface HundredBankerEntry extends HundredBankerChange {
  uid: number;
  name: string;
  icon: string;
  session: WalletSession;
  bankerType: HundredBankerType;
  amount: number;
  maxWinLoseAmount: number;
  bankerCount: number;
  totalBankerCount: number;
  totalWinLoseAmount: number;
  onBanker: boolean;
  order: number;
  proportion?: number;
  pendingChange?: HundredBankerChange;
  pendingCancel?: boolean;
  disconnectCancel?: boolean;
  removed?: boolean;
  dirty?: boolean;
  collateralMember?: CarryMember;
}
export interface HundredBankerRefund {
  e: HundredBankerEntry;
  amount: number;
  remove: boolean;
  credited: boolean;
}
export interface HundredBankerState {
  entries: HundredBankerEntry[];
  refunds: HundredBankerRefund[];
  history: number[][];
  order: number;
  preparedInning?: number;
  task?: Promise<void> | null;
  collaterals?: Map<number, CarryMember>;
}
export interface HundredBankerAllocation {
  entry: HundredBankerEntry;
  cap: number;
  denominator: number;
  bankerType: number;
}
export interface HundredBankerHand {
  bankers?: HundredBankerAllocation[];
  bankerExposure?: number[];
}
export interface HundredBankerTable extends Pick<
  AuthorityTable,
  "inning" | "roomId" | "roomType" | "agentId"
> {
  hundredBankers?: HundredBankerState;
  preparedHand?: HundredBankerHand | null;
  totalBetsByArea?: HundredBet[];
}
export interface HundredBankerIO {
  wallet?: unknown;
  broadcast?: GameSend;
  sendUser?(uid: number, id: number, payload?: unknown): void;
}
/** Public hooks still enter through the original registry/context boundary. */
export interface HundredBankerHost {
  table: RoomState;
  io: HundredBankerIO;
  wallet?: unknown;
  runtime?: unknown;
  session?: WalletSession;
}
export interface HundredBankerPlayerHost extends HundredBankerHost {
  session: WalletSession;
  send: GameSend;
}
export type HundredBankerContext = Omit<HundredBankerHost, "table"> & { table: HundredBankerTable };
export type HundredBankerPlayerContext = Omit<HundredBankerPlayerHost, "table"> & {
  table: HundredBankerTable;
};
export interface HundredBankerRequest {
  roomId?: unknown;
  bankerType?: unknown;
  amount?: unknown;
  maxWinLoseAmount?: unknown;
  bankerCount?: unknown;
}
export type HundredBankerListEntry = Pick<
  HundredBankerEntry,
  | "uid"
  | "name"
  | "icon"
  | "amount"
  | "maxWinLoseAmount"
  | "bankerCount"
  | "totalBankerCount"
  | "totalWinLoseAmount"
  | "onBanker"
> & { proportion: number };
type Prefix = "normal" | "special";
export type HundredBankerList = Record<`${Prefix}MaxWinLoseAvg` | `${Prefix}TotalBet`, number> &
  Record<`${Prefix}BankerDataList`, HundredBankerListEntry[]>;
export interface HundredBankerSettlement extends CardBankerSettlement {
  normalProportion: number;
  specialProportion: number;
}
export interface HundredBankerResult {
  settlements?: ReadonlyMap<number, { areaWinningScores: Readonly<Record<number, number>> }>;
  bankersSettled?: boolean;
  bankerSettlements?: Map<number, CardBankerSettlement>;
  bankerTotalWinLoseMap?: Record<number, number>;
}
