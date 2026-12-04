import type { RoomConfig } from "../../../../shared/types.ts";
import type { WalletSession, WalletLog } from "../../wallet/types.ts";
import type { ScratchTable, ScratchMethod } from "./entry-types.ts";
import type { ScratchHistoryRuntime } from "./history-types.ts";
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
  cfg: Pick<RoomConfig, "state" | "game_room_config_id" | "room_index" | "game_type"> & {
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
