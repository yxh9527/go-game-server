import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "../env.ts";
import { dataCenterTarget, dataCenterChannelOptions } from "./dataCenterDiscovery.ts";
import type {
  StorageRpcError,
  StorageClient,
  StorageRawMatchSnapshot,
  StorageMatchDocument,
  StorageMatchStage,
  StorageMatchWork,
  StorageTransportOptions,
  StorageTransport,
  StorageCached,
  StorageOpening,
} from "../types/storage-transport-types.ts";

const protoFile = fileURLToPath(new URL("../proto/gogame.proto", import.meta.url));
const fail = (message: string, status = 503) => Object.assign(new Error(message), { status });
const rpcError = (error: StorageRpcError) =>
  Object.assign(error, {
    status:
      (
        { 3: 400, 5: 404, 7: 403, 8: 413, 9: 409, 12: 503, 14: 503, 4: 504 } as Readonly<
          Record<number, number>
        >
      )[error.code] || 503,
  });
let cached: StorageCached | null | undefined;
let opening: StorageOpening | null | undefined;

export function createStorageTransport(
  rawClient: object,
  { metadata, timeoutMs = 10000, transactionTimeoutMs = 60000 }: StorageTransportOptions = {},
) {
  const client = rawClient as StorageClient;
  const options = (duration: number) => ({ deadline: new Date(Date.now() + duration) });
  return {
    call<T = unknown>(operation: string, payload: unknown = {}) {
      return new Promise<T>((resolve, reject) => {
        client.Call(
          { operation, payload: JSON.stringify(payload) },
          metadata,
          options(timeoutMs),
          (error, response) => {
            if (error) return reject(rpcError(error));
            try {
              resolve(JSON.parse(response!.payload) as T);
            } catch {
              reject(fail("data-center 返回无效的存储数据"));
            }
          },
        );
      });
    },
    withMatch<T>(id: unknown, work: StorageMatchWork<T>) {
      return new Promise<T | null>((resolve, reject) => {
        const stream = client.MatchTransaction(metadata, options(transactionTimeoutMs));
        let value!: T | null,
          stage: StorageMatchStage = "begin",
          done = false,
          chain = Promise.resolve();
        function finish(error: unknown) {
          if (done) return;
          done = true;
          if (error) {
            stream.cancel();
            reject(error);
          } else resolve(value);
        }
        stream.on("error", (error) => finish(rpcError(error)));
        stream.on("data", (message) => {
          chain = chain
            .then(async () => {
              if (done) return;
              if (message.phase === "absent" && stage === "begin") {
                if (JSON.parse(message.payload) !== null)
                  throw fail("data-center 比赛缺失响应无效");
                stage = "absent";
                value = null;
                stream.end();
                return;
              }
              if (message.phase === "snapshot" && stage === "begin") {
                const tx = JSON.parse(message.payload) as StorageRawMatchSnapshot;
                if (
                  Number(tx.row?.id) !== Number(id) ||
                  !tx.state ||
                  !tx.state.registrations ||
                  !Array.isArray(tx.state.outbox)
                )
                  throw fail("data-center 比赛事务快照无效");
                stage = "working";
                value = await work(tx as StorageMatchDocument);
                if (done) return;
                stage = "commit";
                stream.write({ operation: "commit", payload: JSON.stringify(tx) });
                stream.end();
                return;
              }
              if (message.phase === "committed" && stage === "commit") {
                stage = "committed";
                return;
              }
              throw fail("data-center 比赛事务消息顺序无效");
            })
            .catch(finish);
        });
        stream.on("end", () => {
          chain
            .then(() =>
              finish(
                ["committed", "absent"].includes(stage)
                  ? null
                  : fail("比赛事务未确认提交，需按权威状态重试"),
              ),
            )
            .catch(finish);
        });
        stream.write({ operation: "begin", payload: JSON.stringify({ id: Number(id) }) });
      });
    },
    close() {
      client.close();
    },
  } satisfies StorageTransport;
}

export async function getGogameStorageClient(): Promise<StorageTransport> {
  const address = dataCenterTarget();
  const token = String(env.config.data_center_token || process.env.GOGAME_DATA_CENTER_TOKEN || "");
  if (!token) throw fail("未配置 data-center 业务存储凭证");
  if (cached && cached.address === address && cached.token === token) return cached.transport;
  if (opening && opening.address === address && opening.token === token) return opening.promise;
  cached?.transport.close();
  const attempt = { address, token } as StorageOpening;
  attempt.promise = (async () => {
    const grpc = await import("@grpc/grpc-js"),
      loader = await import("@grpc/proto-loader");
    const definition = loader.loadSync(protoFile, {
      keepCase: true,
      longs: String,
      defaults: true,
      includeDirs: [path.dirname(protoFile)],
    });
    const Service = (
      grpc.loadPackageDefinition(definition).datacenter as import("@grpc/grpc-js").GrpcObject
    ).GogameStorageService as import("@grpc/grpc-js").ServiceClientConstructor;
    const client = new Service(address, grpc.credentials.createInsecure(), {
      ...dataCenterChannelOptions(grpc, address),
      "grpc.max_receive_message_length": 32 * 1024 * 1024,
      "grpc.max_send_message_length": 32 * 1024 * 1024,
    });
    const metadata = new grpc.Metadata();
    metadata.set("x-gogame-storage-token", token);
    const transport = createStorageTransport(client, { metadata });
    cached = { address, token, transport };
    return transport;
  })();
  opening = attempt;
  try {
    return await attempt.promise;
  } finally {
    if (opening === attempt) opening = null;
  }
}
export function closeGogameStorageClient() {
  cached?.transport.close();
  cached = null;
}
