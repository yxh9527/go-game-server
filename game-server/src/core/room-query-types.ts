import type {
  GameRuntime,
  GameServerNode,
  RoomConfig,
  ServiceConfig,
} from "../../../shared/types";
import type { PanelSession, PanelServiceTable } from "./player-panel-service-types";
import type { StoredFairProof } from "./fair-types";
import type { RoomAccessContext } from "./room-access-types";

/** Fields remain untrusted until the original branch checks/converts them. */
export interface RoomQueryRequest {
  userId?: unknown;
  token?: unknown;
  action?: unknown;
  request?: unknown;
  roomId?: unknown;
  targetUid?: unknown;
  pageNum?: unknown;
  pageSize?: unknown;
  gameRoomId?: unknown;
  currentInning?: unknown;
  roomType?: unknown;
  gameType?: unknown;
  kind?: unknown;
  page?: unknown;
  size?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  inning?: unknown;
  sortDesc?: unknown;
  gameRoomConfigId?: unknown;
  roomIndex?: unknown;
}
export interface RoomQuerySocket {
  readyState: number;
  send(frame: string): unknown;
}
export interface RoomQueryResponse {
  code: unknown;
  data?: unknown;
  error?: unknown;
}
export interface RoomQueryError {
  status?: unknown;
  code?: unknown;
  message?: unknown;
}
export interface RoomQueryProfile {
  agentId?: unknown;
  currency?: { symbol?: string };
  currencyType?: string;
}
export interface RoomQuerySession extends PanelSession {
  loginRole?: "primary" | "hundred";
}
export interface RoomQueryTable extends PanelServiceTable {
  closing?: boolean;
}
export interface RoomQueryGateway {
  validateToken?(token: unknown, userId: number): unknown | PromiseLike<unknown>;
  getLoginData(userId: number): Promise<RoomQueryProfile>;
  fairProof(
    action: "read",
    query: { agentId: number; userId: number; roomId: number; inning: number; roomType: number },
  ): Promise<StoredFairProof | null>;
}
export interface RoomQueryRuntime {
  env?: string;
  config?: ServiceConfig;
  configs?: RoomConfig[];
  gameServerDraining?: unknown;
  gateway?: RoomQueryGateway;
  rpc?: { gateway?: RoomQueryGateway };
  registry: {
    sessions: ReadonlyMap<unknown, RoomQuerySession>;
    getTable(roomId: number, agentId: number, gameId: string | undefined): RoomQueryTable | null;
    listAgentGameRooms(agentId: number): RoomQueryTable[];
  };
  wallet: {
    load(account: {
      userId: number;
      agentId: number;
      wallet: number;
    }): unknown | PromiseLike<unknown>;
  };
  log: { error(...values: unknown[]): void };
}
export interface RoomQueryContext extends Pick<
  RoomAccessContext,
  "financeRoutes" | "gameServerSlot" | "assertHundredAgentOwner" | "resolveRoomGameRoute"
> {
  runtime: GameRuntime;
  gameOf: (type: number | undefined) => { id: string; kind: string } | null | undefined;
  pool: Pick<
    ReturnType<typeof import("./room-pool").createRoomPool>,
    "list" | "allocate" | "prepareIndices"
  >;
  hundredOwner: (agentId: number, fresh?: boolean) => Promise<GameServerNode>;
  publicGameServerDomain: typeof import("../../../shared/game-server-routing").publicGameServerDomain;
  smartBet: Pick<ReturnType<typeof import("./smart-bet").createSmartBet>, "command">;
  playerPanel: Pick<
    Awaited<ReturnType<typeof import("./player-panel").createPlayerPanel>>,
    "profile" | "records"
  >;
  fair: Pick<typeof import("./fair-code"), "fairCodeDetail" | "restoreFairProof">;
  cashWallet: Pick<ReturnType<typeof import("../wallet/index").walletOf>, "refreshCarry">;
  userCenter: Pick<ReturnType<typeof import("./user-center").installUserCenter>, "query">;
}
