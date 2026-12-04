import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  GameRuntime,
  GameRegistry,
  RoomConfig,
  ServiceConfig,
  Environment,
  GameSocket,
} from "../../shared/types";
import type { RpcAdapter } from "../../shared/rpc/index";
import type { RpcWallet } from "./wallet/types";
import type { ResidentTickState } from "../../shared/resident-tick";
import type { FaultRoom } from "../../shared/game-server-routing-types";

/** The dispatcher internals remain a separate migration boundary. */
export interface GameBootHandler {
  onMessage(socket: GameSocket, data: Buffer): unknown;
  onClose?(socket: GameSocket): unknown;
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
