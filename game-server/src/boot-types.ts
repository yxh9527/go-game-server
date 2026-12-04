import type { IncomingMessage, ServerResponse } from "node:http";
import type { WebSocket, RawData } from "ws";
import type {
  GameRuntime,
  GameRegistry,
  RoomConfig,
  ServiceConfig,
  Environment,
} from "../../shared/types.ts";
import type { RpcAdapter } from "../../shared/rpc/index.ts";
import type { RpcWallet } from "./wallet/types.ts";
import type { ResidentTickState } from "../../shared/resident-tick.ts";
import type { FaultRoom } from "../../shared/game-server-routing-types.ts";

/** The dispatcher internals remain a separate migration boundary. */
export interface GameBootHandler {
  onMessage(socket: WebSocket, data: RawData): unknown;
  onClose?(socket: WebSocket): unknown;
  tick(): unknown;
  handleLocalRequest?(request: IncomingMessage, response: ServerResponse): unknown;
  getDevHoldemRecordDetail?(
    roomId: unknown,
    inning: unknown,
    userId?: unknown,
    agentId?: unknown,
  ): unknown;
}
export interface GameHandlerExports {
  createHandler(runtime: GameRuntime): Promise<GameBootHandler>;
}
export interface GameBootRuntime extends GameRuntime {
  config: ServiceConfig;
  env: Environment;
  log: Console;
  hotVersion: string | number;
  registry: GameRegistry;
  configs: RoomConfig[];
  rpc: RpcAdapter;
  wallet: RpcWallet;
  store: RpcAdapter["lobby"];
  bus: RpcAdapter["bus"];
  gateway: RpcAdapter["gateway"];
  tournamentRooms?: { matches: ReadonlyMap<unknown, unknown> };
  residentTick?: ResidentTickState;
  gameServerDraining?: boolean;
  getDevHoldemRecordDetail?: GameBootHandler["getDevHoldemRecordDetail"];
}
export interface GameBootError {
  message?: unknown;
  gameTable?: FaultRoom;
}
