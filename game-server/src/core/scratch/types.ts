import type { SlotsSettings, SlotsTable } from "../slots/types";
import type {
  ScratchTicketRules,
  ScratchPrize,
  ScratchCandidateId,
  ScratchCandidateMode,
} from "./ticket-rules";
import type { RoomConfig } from "../../../../shared/types";
import type { WalletSession, WalletLog } from "../../wallet/types";
import type { FinanceRouteIndex } from "../../../../shared/rpc/game-routes";

export type ScratchTicketKind = "ggl1" | "ggl2";
export interface ScratchReelProfile {
  readonly rows: number;
  readonly strips: readonly (readonly number[])[];
}
export interface ScratchSettings extends SlotsSettings {
  kind: "slots";
  confRoomType: string;
  gameName: string;
  title: string;
  defaultConfigId: number;
  defaultMaxBet: number;
  ticketKind: ScratchTicketKind;
  winSymbol: number;
  reelProfile: ScratchReelProfile;
  denominations: readonly number[];
  winMultipliers: readonly number[];
}
export interface ScratchTable extends SlotsTable {
  config: ScratchSettings;
  readonly ticketRules: ScratchTicketRules;
  agentId?: number;
}
export type ScratchMethod = "state" | "reveal" | "search" | "purchase";
export interface ScratchResponse extends Record<string, unknown> {
  code: number;
}

export interface ScratchRequest {
  kind?: unknown;
  faceValue?: unknown;
  revealMode?: unknown;
  serialFull?: unknown;
  purchaseMode?: unknown;
  bookId7List?: unknown;
  serialFulls?: unknown;
  searchType?: unknown;
}
export interface ScratchServiceResult extends Record<string, unknown> {
  code: number;
  serialFull?: unknown;
  faceValue?: unknown;
  winAmount?: unknown;
  walletAmount?: unknown;
  finalReportStored?: unknown;
  purchaseRoomId?: unknown;
  claimedAt?: unknown;
  huMask?: unknown;
  huCount?: unknown;
  multiplier?: unknown;
}
export interface ScratchReportOptions {
  key: string;
  inning: number;
  originRoomId?: unknown;
  endedAt?: unknown;
  publicResult: {
    serialFull: string;
    faceValue: number;
    winAmount: number;
    huMask: unknown;
    huCount?: unknown;
    multiplier?: unknown;
    winInfo: {
      serialNo: string;
      faceValue: number;
      amount: number;
      huMask: unknown;
      huCount?: unknown;
      multiplier?: unknown;
    };
  };
}
export interface ScratchEngineTable extends Omit<ScratchTable, "cfg"> {
  cfg: Pick<RoomConfig, "state" | "game_room_config_id" | "room_index" | "game_type" | "game_number"> & {
    hundred_max_bet?: unknown;
    finance_game_id?: unknown;
  };
  closing?: boolean;
  retired?: boolean;
  scratchTicketState?: object;
  recordUserCenter?(
    rows: { uid?: number; score: number; xiaZhuData: number; walletAmount?: unknown }[],
    options: ScratchReportOptions,
  ): unknown;
}
export interface ScratchEngineSession extends WalletSession {
  inRoom?: boolean;
  roomClosing?: boolean;
  roomHydrating?: boolean;
}
/** These existing service implementations retain their original queues and
 * financial responsibility. This is the strict engine's trusted caller view. */
export interface ScratchTicketService {
  readonly authoritative?: boolean;
  state(
    ctx: ScratchEngineContext,
    body: ScratchRequest,
  ): Promise<ScratchServiceResult | null | undefined>;
  reveal(
    ctx: ScratchEngineContext,
    body: ScratchRequest,
  ): Promise<ScratchServiceResult | null | undefined>;
  search(
    ctx: ScratchEngineContext,
    body: ScratchRequest,
  ): Promise<ScratchServiceResult | null | undefined>;
  purchase(
    ctx: ScratchEngineContext,
    body: ScratchRequest,
  ): Promise<ScratchServiceResult | null | undefined>;
  history(ctx: ScratchEngineContext): Promise<unknown[]>;
}
export interface ScratchEngineRuntime extends ScratchHistoryRuntime {
  env?: string;
  scratchTickets?: ScratchTicketService;
  scratchTicketState?: object;
  log?: WalletLog;
}
/** The entry that selected this game supplies its concrete resident table and service. */
export interface ScratchEngineContext {
  table: ScratchEngineTable;
  session: ScratchEngineSession;
  runtime?: ScratchEngineRuntime;
  multiBet?: boolean;
  financialGameId?: unknown;
  wallet?: unknown;
  io?: unknown;
  send?: unknown;
}
export type ScratchEngineOptions = Omit<ScratchEngineContext, "table" | "session">;
export interface DevelopmentScratchTicketsExports {
  createScratchTickets(options: { resident: object }): ScratchTicketService;
}

export interface ScratchHistoryAccount {
  agentId: number;
  userId: number;
  currency: string;
}
export interface ScratchHistoryQuery extends ScratchHistoryAccount {
  gameId: number;
  roomType: number;
  roomId: number;
  gameRoomId: number;
  size: number;
  startTime: number;
  endTime: number;
}
export interface ScratchHistoryStoredRow {
  userId?: unknown;
  agentId?: unknown;
  currency?: unknown;
  gameId?: unknown;
  log?: unknown;
}
export interface ScratchHistoryRawLog {
  roomType?: unknown;
  roomId?: unknown;
  gameRoomId?: unknown;
  serialNo?: unknown;
  faceValue?: unknown;
  huMask?: unknown;
  huCount?: unknown;
  multiplier?: unknown;
  amount?: unknown;
}
export interface ScratchHistoryWin {
  serialNo: string;
  faceValue: number;
  huMask: number[];
  huCount: number;
  multiplier: number;
  prizeTier: ScratchPrize["prizeTier"];
  roomType: number;
  amount: number;
}
export interface ScratchHistoryResult {
  gameRoomId: number;
  winInfo: ScratchHistoryWin[];
}
export interface ScratchHistoryReads {
  pending: Map<string, Promise<ScratchHistoryResult>>;
}
export interface ScratchHistoryGateway {
  getScratchHistory?(query: ScratchHistoryQuery): Promise<{ records?: unknown }>;
}
export interface ScratchHistoryCache {
  getCache(key: string): Promise<unknown>;
  setCache(key: string, value: string, ttl: number): Promise<unknown>;
}
export interface ScratchHistoryRuntime {
  scratchHistoryReads?: ScratchHistoryReads;
  rpc?: { bus?: ScratchHistoryCache; gateway?: ScratchHistoryGateway };
  gateway?: ScratchHistoryGateway;
}
export interface ScratchHistoryTable {
  roomId: number;
  roomType: number;
  gameRoomId: number;
  agentId?: number;
  cfg?: { finance_game_id?: unknown };
  config: Pick<ScratchSettings, "roomTypes" | "denominations" | "winMultipliers" | "winSymbol">;
  readonly ticketRules: Pick<ScratchTicketRules, "evaluate">;
}
export interface ScratchHistoryContext {
  table: ScratchHistoryTable;
  session: { agentId?: number; userId?: number; currency?: string };
  runtime: ScratchHistoryRuntime;
  financialGameId?: unknown;
}

export interface ScratchRpcRequest {
  kind?: string;
  faceValue?: number;
  revealMode?: string;
  serialFull?: string;
  purchaseMode?: string;
  searchType?: string;
  bookTail?: string;
  ticketTail?: string;
  bookId7List?: readonly string[];
  serialFulls?: readonly string[];
}
export type ScratchRpcSnapshot = Readonly<ScratchRpcRequest>;
export interface ScratchRpcScope {
  agent: number;
  userId: number;
  gameId: number;
  level: number;
  currency: string;
  roomId: number;
  gameRoomId: number;
  roomType: number;
  kind: ScratchSettings["ticketKind"];
}
export interface ScratchRpcCandidate {
  id: ScratchCandidateId;
  mode: ScratchCandidateMode;
  tickets: readonly {
    roundId: string;
    serialFull: string;
    huMask: readonly number[];
    reelVersion: string;
  }[];
}
export interface ScratchRpcInput extends ScratchRpcScope {
  requestId?: string;
  faceValue?: number;
  refs?: readonly string[];
  purchaseMode?: string;
  candidates?: ScratchRpcCandidate[];
  searchType?: string;
  bookTail?: string;
  ticketTail?: string;
  serialFull?: string;
}
export type ScratchRpcOperation = "state" | "search" | "allocate" | "issue" | "reveal";
export interface ScratchRpcRawTicket {
  serialFull?: unknown;
  faceValue?: unknown;
  gglKind?: unknown;
}
/** The provider contract supplies the code and allocation shape. The adapter
 * validates public ticket fields and prizes along its original paths. */
export interface ScratchRpcResponse extends ScratchServiceResult {
  pendingTickets?: { readonly length?: unknown } | null;
  matchedSerials?: readonly string[] | null;
  newTickets?: unknown;
  denominations?: unknown;
  winMultipliers?: unknown;
  gglKind?: unknown;
}
export interface ScratchRpcIssuedResponse extends ScratchRpcResponse {
  newTickets: ScratchRpcRawTicket[];
}
export interface ScratchRpcGateway {
  scratch(operation: ScratchRpcOperation, input: ScratchRpcInput): Promise<ScratchRpcResponse>;
}
export interface ScratchRpcOwner {
  tasks: Map<string, Promise<unknown>>;
  pendingCounts: Map<string, number>;
  pendingTotal: number;
}
export interface ScratchRpcResident extends ScratchRpcGateway {
  [key: symbol]: ScratchRpcOwner | undefined;
}
export interface ScratchRpcRoutes {
  routes: Pick<FinanceRouteIndex, "resolve">;
}
export interface ScratchRpcTable extends Omit<ScratchEngineTable, "cfg"> {
  cfg: ScratchEngineTable["cfg"] & { finance_level?: unknown };
}
export interface ScratchRpcContext extends Omit<ScratchEngineContext, "table" | "runtime"> {
  table: ScratchRpcTable;
  runtime: ScratchEngineRuntime & {
    wallet: {
      guardExternalMoney(session: WalletSession): unknown;
      load(session: WalletSession): Promise<unknown>;
    };
  };
}
export interface ScratchRpcAccepted {
  input: ScratchRpcScope;
  config: ScratchSettings;
  ticketRules: ScratchRpcTable["ticketRules"];
}
export interface ScratchRpcError {
  uncertain?: unknown;
  code?: unknown;
  businessCode?: unknown;
  message?: string;
}
