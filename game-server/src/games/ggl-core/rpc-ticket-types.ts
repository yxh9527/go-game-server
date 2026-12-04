import type { WalletSession } from "../../wallet/types.ts";
import type { FinanceRouteIndex } from "../../../../shared/rpc/game-routes.ts";
import type {
  ScratchEngineContext,
  ScratchEngineRuntime,
  ScratchEngineTable,
  ScratchServiceResult,
} from "./engine-types.ts";
import type { ScratchSettings } from "./entry-types.ts";
import type { ScratchCandidateId, ScratchCandidateMode } from "./control-plan.ts";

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
  kind: "ggl1" | "ggl2";
}
export interface ScratchRpcCandidate {
  id: ScratchCandidateId;
  mode: ScratchCandidateMode;
  tickets: {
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
/** Older resident owners may not yet have admission counters. The factory
 * initializes those original fields before admitting work. */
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
}
export interface ScratchRpcError {
  uncertain?: unknown;
  code?: unknown;
  businessCode?: unknown;
  message?: string;
}
