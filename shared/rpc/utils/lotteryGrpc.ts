import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "../env.ts";
import { redisGrpcChannelOptions, redisGrpcTarget } from "./dataCenterDiscovery.ts";
import type {
  LotteryEndpointConfig,
  LotteryMethod,
  LotteryResponse,
  LotteryRpcError,
  LotteryUnaryMethod,
  LotteryUnaryClient,
  LotteryTransportOptions,
  LotteryTransport,
} from "../types/lottery-transport-types.ts";

const protoFile = fileURLToPath(new URL("../proto/lottery.proto", import.meta.url));
const methods = [
  "Bet",
  "PrePay",
  "RenewReservation",
  "Settlement",
  "GetRoundFinanceState",
  "CancelBet",
  "GetPoolControlDecision",
  "GetBalance",
  "ScratchAction",
] as const;
const transports = new Map<string, Promise<LotteryTransport>>();
const failure = (message: string, code = "LOTTERY_UNAVAILABLE", status = 503) =>
  Object.assign(new Error(message), { code, status });

// A write owner is explicit. Silently redistributing an agent when a node fails
// would violate the backend's single-writer requirement for pool statistics.
export function resolveLotteryAddress(config: unknown, agent: unknown): string {
  if (typeof config === "string" && config.trim()) return config.trim();
  const route = config as LotteryEndpointConfig | null | undefined;
  if (route?.address) return String(route.address);
  const node = route?.agents?.[String(agent)];
  if (node !== undefined && route?.nodes?.[node]) return String(route.nodes[node]);
  throw failure("Lottery endpoint or agent write owner is not configured", "LOTTERY_ROUTE_MISSING");
}

export function createLotteryTransport(
  rawClient: object,
  { timeoutMs = 3000, metadata }: LotteryTransportOptions = {},
): LotteryTransport {
  const client = rawClient as LotteryUnaryClient;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error("Invalid RPC deadline");
  const result = {} as LotteryTransport;
  for (const method of methods)
    result[(method[0].toLowerCase() + method.slice(1)) as LotteryMethod] = (request: unknown) =>
      new Promise<LotteryResponse>((resolve, reject) => {
        const invoke = (client[method] ||
          client[method[0].toLowerCase() + method.slice(1)]) as LotteryUnaryMethod;
        if (typeof invoke !== "function")
          return reject(failure("Lottery RPC is missing: " + method, "LOTTERY_PROTOCOL_MISSING"));
        const callback = (error: LotteryRpcError | null | undefined, rawResponse?: unknown) => {
          const response = rawResponse as { code?: unknown } | null | undefined;
          if (error)
            return reject(
              Object.assign(error, {
                status:
                  (
                    { 3: 400, 7: 403, 8: 429, 9: 409, 4: 504, 12: 503, 14: 503 } as Readonly<
                      Record<number, number>
                    >
                  )[error.code] || 503,
                uncertain: [1, 2, 4, 13, 14].includes(error.code),
              }),
            );
          if (!response || !Number.isInteger(response.code))
            return reject(
              failure("Lottery response has no business code", "LOTTERY_RESPONSE_INVALID"),
            );
          resolve(response as LotteryResponse);
        };
        const options = { deadline: new Date(Date.now() + timeoutMs) };
        if (metadata) invoke.call(client, request, metadata, options, callback);
        else invoke.call(client, request, options, callback);
      });
  result.close = () => client.close?.();
  return result;
}

export async function getLotteryClient(agent: unknown): Promise<LotteryTransport> {
  const config = env.config.lottery;
  const useRegistry = config == null || (typeof config === "string" && !config.trim());
  const address = useRegistry
    ? redisGrpcTarget(env.config.lottery_service || "go-lottery", true)
    : resolveLotteryAddress(config, agent);
  const timeoutMs = Number(env.config.lottery_timeout_ms || 3000);
  const key = JSON.stringify([address, timeoutMs]);
  if (!transports.has(key)) {
    const opening = (async () => {
      const grpc = await import("@grpc/grpc-js"),
        loader = await import("@grpc/proto-loader");
      const definition = loader.loadSync(protoFile, {
        keepCase: true,
        longs: String,
        enums: Number,
        defaults: true,
        includeDirs: [path.dirname(protoFile)],
      });
      const Service = (
        grpc.loadPackageDefinition(definition).lottery as import("@grpc/grpc-js").GrpcObject
      ).LotteryService as import("@grpc/grpc-js").ServiceClientConstructor;
      const client = new Service(address, grpc.credentials.createInsecure(), {
        ...redisGrpcChannelOptions(grpc, address),
        "grpc.max_receive_message_length": 32 * 1024 * 1024,
        "grpc.max_send_message_length": 32 * 1024 * 1024,
      });
      return createLotteryTransport(client, { timeoutMs, metadata: new grpc.Metadata() });
    })();
    transports.set(key, opening);
    opening.catch(() => {
      if (transports.get(key) === opening) transports.delete(key);
    });
  }
  return transports.get(key)!;
}
export async function closeLotteryClients() {
  const pending = [...transports.values()];
  transports.clear();
  await Promise.allSettled(pending.map(async (transport) => (await transport).close()));
}
