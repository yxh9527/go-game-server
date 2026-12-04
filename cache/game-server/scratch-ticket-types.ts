import type {
  ScratchEngineContext,
  ScratchRequest,
} from "../../game-server/src/games/ggl-core/engine-types.ts";

export type DevelopmentScratchKind = "ggl1" | "ggl2";
export interface DevelopmentScratchRequest extends ScratchRequest {
  bookTail?: unknown;
  ticketTail?: unknown;
}
export interface DevelopmentScratchTicket extends ReturnType<
  typeof import("../../game-server/src/games/ggl-core/rules.ts").prizeFromMask
> {
  serialFull: string;
  faceValue: number;
  kind: DevelopmentScratchKind;
  huMask: number[];
  winAmount: number;
  roomId: number;
  roomType: number;
  gameRoomId: number;
  credited: boolean;
  complete: boolean;
}
export interface DevelopmentScratchHistoryRow {
  huCount: number;
  amount: number;
  huMask: number[];
  faceValue: number;
  multiplier: number;
  roomType: number;
  serialNo: string;
  roomId: number;
  gameRoomId: number;
}
export interface DevelopmentScratchOffer {
  kind: DevelopmentScratchKind;
  book: boolean;
  serials: string[];
  expires: number;
}
export interface DevelopmentScratchAccount {
  pending: Map<string, DevelopmentScratchTicket>;
  revealed: Map<string, DevelopmentScratchTicket>;
  history: DevelopmentScratchHistoryRow[];
  accumulated: Record<Uppercase<DevelopmentScratchKind>, number>;
  offers: Map<string, DevelopmentScratchOffer>;
  lastSeen?: number;
}
export interface DevelopmentScratchSale {
  owner: string;
  at: number;
}
export interface DevelopmentScratchResident {
  accounts?: Map<string, DevelopmentScratchAccount>;
  markets?: Map<string, Map<string, DevelopmentScratchSale>>;
  tasks?: Map<string, Promise<unknown>>;
  bookSequence?: number;
  nextSweep?: number;
}
/** Resident injection is the existing same-object boundary; initializing a
 * factory must preserve the old maps and in-flight tasks. */
export interface DevelopmentScratchOptions {
  resident?: object;
  draw?: (ctx: ScratchEngineContext) => readonly number[];
  now?: () => number;
}
