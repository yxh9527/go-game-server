import { prodDeps, setProdDeps } from "../../shared/rpc/implementations/prod/prodDeps.ts";
import type { BusRedis } from "../../shared/rpc/types/bus-prod-types.ts";

// Transport tests use a real gRPC server and an isolated registry record.
// Redis lease behavior itself is tested against a real local Redis process.
export function useDataCenterRegistration(port: number): () => void {
  const previous = prodDeps.redis;
  const name = "go-datacenter";
  const key = `/grpc/registry/${name}/${name}-1`;
  const redis: BusRedis = {
    async scan(_cursor, _match, pattern) {
      return ["0", pattern === `/grpc/registry/${name}/${name}-*` ? [key] : []];
    },
    async get(requested) {
      return requested === key ? JSON.stringify({ name, addr: "127.0.0.1", port, id: 1 }) : null;
    },
    async set() {},
    publish() {},
  };
  setProdDeps({ redis });
  return () => setProdDeps({ redis: previous });
}
