import type { GameKind } from "../../../shared/types";
import type { FairPersistence, StoredFairProof } from "./fair-types";
import type { PlayerNote } from "../../../shared/player-panel-types";
import type { HundredSubscriptionSession } from "./hundred-subscription-types";

export interface RoomTransportSocket {
  readyState: number;
  send(frame: Buffer): unknown;
  close?(code?: number, reason?: string): unknown;
}
export interface RoomTransportSession extends HundredSubscriptionSession {
  roomId?: number;
  gameId?: string;
  roomHydrating?: boolean;
  authenticated?: boolean;
  superseded?: boolean;
  inRoom?: boolean;
  openHundredGame?: unknown;
  wallet?: number;
  ws?: RoomTransportSocket;
  playerPanelNotes?: ReadonlyMap<number, PlayerNote>;
}
export interface RoomTransportTable {
  roomId?: number;
  roomType?: number;
  gameId?: string;
  kind?: GameKind;
  agentId?: number;
  members?: { uid?: unknown }[];
  fairPersistence?: FairPersistence;
}
export interface RoomTransportRuntime {
  env?: string;
  configs: { state?: unknown; room_type?: unknown }[];
  registry: {
    sessions: Map<RoomTransportSocket, RoomTransportSession>;
    session(socket: RoomTransportSocket): RoomTransportSession | null;
    getTable(
      roomId: number | undefined,
      agentId?: number,
      gameId?: string,
    ): RoomTransportTable | null;
  };
  wallet: { deliver?(work: () => void): unknown };
  gateway?: { fairProof(action: "write", body: { record: StoredFairProof }): unknown };
  rpc?: { gateway?: { fairProof(action: "write", body: { record: StoredFairProof }): unknown } };
}
export interface RoomTransportContext {
  runtime: RoomTransportRuntime;
  PUSH: typeof import("../messages").PUSH;
  codec: Pick<typeof import("../codec"), "encodeFrame">;
  seatView: Pick<typeof import("./seat-view"), "projectSeatMessage" | "needsSeatViewRefresh">;
  fair: {
    deliverAfterFairProof(
      table: RoomTransportTable | null,
      ws: RoomTransportSocket,
      frame: Buffer,
      send: () => void,
    ): void;
  };
  subscriptionsModule: {
    hundredContexts(session: RoomTransportSession, table: RoomTransportTable): number[];
  };
  projectPlayerNotes: typeof import("../../../shared/player-panel").projectPlayerNotes;
}
