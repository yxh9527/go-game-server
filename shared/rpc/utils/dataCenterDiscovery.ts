import { isIP } from "node:net";
import { env } from "../env.ts";
import { prodDeps } from "../implementations/prod/prodDeps.ts";
import type { BusRedis } from "../types/bus-prod-types.ts";
import type { ChannelOptions, experimental } from "@grpc/grpc-js";

type Endpoint = experimental.Endpoint;
type GrpcUri = experimental.GrpcUri;
type ResolverListener = experimental.ResolverListener;

const scheme = "gogame-redis";
const singleOwnerScheme = "gogame-redis-single";
const refreshMs = 5000;
type Grpc = typeof import("@grpc/grpc-js");
type RegistryRedis = BusRedis & Required<Pick<BusRedis, "scan">>;
const scans = new WeakMap<RegistryRedis, Map<string, Promise<Endpoint[]>>>();

function recordAddress(raw: string, service: string) {
  try {
    const { name, addr, port } = JSON.parse(raw) as {
      name?: unknown;
      addr?: unknown;
      port?: unknown;
    };
    if (name !== service || typeof addr !== "string" || typeof port !== "number") return;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return;
    if (addr === "0.0.0.0" || addr === "::") return;
    if (!isIP(addr) && !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(addr)) return;
    return { host: addr, port };
  } catch {
    return;
  }
}

function readRegistry(redis: RegistryRedis, service: string): Promise<Endpoint[]> {
  let pending = scans.get(redis);
  if (!pending) scans.set(redis, (pending = new Map()));
  const existing = pending.get(service);
  if (existing) return existing;
  const attempt = (async () => {
    const endpoints = new Map<string, Endpoint>();
    let cursor = "0";
    do {
      const [next, keys] = await redis.scan(
        cursor,
        "MATCH",
        `/grpc/registry/${service}/${service}-*`,
        "COUNT",
        100,
      );
      cursor = next;
      await Promise.all(
        keys.map(async (key) => {
          const raw = await redis.get(key);
          if (!raw) return;
          const address = recordAddress(raw, service);
          if (address) endpoints.set(JSON.stringify(address), { addresses: [address] });
        }),
      );
    } while (cursor !== "0");
    return [...endpoints.keys()].sort().map((key) => endpoints.get(key)!);
  })().finally(() => pending.delete(service));
  pending.set(service, attempt);
  return attempt;
}

let registered = false;
function register(grpc: Grpc) {
  if (registered) return;
  const { registerResolver, statusOrFromValue } = grpc.experimental;
  class RedisResolver {
    private timer?: ReturnType<typeof setInterval>;
    private loading = false;
    private previous = "";
    private selectedAddress?: string;
    private generation = 0;
    private readonly target: GrpcUri;
    private readonly listener: ResolverListener;
    constructor(target: GrpcUri, listener: ResolverListener) {
      this.target = target;
      this.listener = listener;
    }
    static getDefaultAuthority(target: GrpcUri) {
      return target.path;
    }
    updateResolution() {
      if (this.timer) return;
      this.timer = setInterval(() => void this.refresh(), refreshMs);
      this.timer.unref();
      void this.refresh();
    }
    destroy() {
      clearInterval(this.timer);
      this.timer = undefined;
      this.previous = "";
      this.selectedAddress = undefined;
      this.loading = false;
      this.generation++;
    }
    private async refresh() {
      if (this.loading) return;
      this.loading = true;
      const generation = this.generation,
        service = this.target.path;
      await Promise.resolve();
      if (this.generation !== generation) return;
      let endpoints: Endpoint[] = [];
      let note = `No active Redis registrations for ${service}`;
      try {
        const redis = prodDeps.redis;
        if (redis?.scan) endpoints = await readRegistry(redis as RegistryRedis, service);
        else note = `Redis discovery is unavailable for ${service}`;
      } catch {
        note = `Redis discovery failed for ${service}`;
      }
      if (this.target.scheme === singleOwnerScheme && endpoints.length > 1) {
        endpoints = [];
        note = `Multiple Redis registrations for ${service}; expected one write owner`;
      }
      if (this.generation !== generation) return;
      if (this.target.scheme === scheme) {
        // Keep one node on this channel while its lease is present. Choose
        // again for future RPCs when that registration disappears.
        const selected =
          endpoints.find(
            (endpoint) => JSON.stringify(endpoint.addresses) === this.selectedAddress,
          ) ?? endpoints[Math.floor(Math.random() * endpoints.length)];
        this.selectedAddress = selected && JSON.stringify(selected.addresses);
        endpoints = selected ? [selected] : [];
      }
      this.loading = false;
      const state = JSON.stringify([endpoints, note]);
      if (state !== this.previous && this.listener(statusOrFromValue(endpoints), {}, null, note)) {
        this.previous = state;
      }
    }
  }
  registerResolver(scheme, RedisResolver);
  registerResolver(singleOwnerScheme, RedisResolver);
  registered = true;
}

export function redisGrpcTarget(name: string, singleOwner = false): string {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name))
    throw new Error("Invalid Redis gRPC registry service name");
  return (singleOwner ? singleOwnerScheme : scheme) + ":" + name;
}

export function dataCenterTarget(): string {
  return redisGrpcTarget(env.config.data_center_service || "go-datacenter");
}

export function redisGrpcChannelOptions(grpc: Grpc, target: string): ChannelOptions {
  if (!target.startsWith(scheme + ":") && !target.startsWith(singleOwnerScheme + ":")) return {};
  register(grpc);
  return {
    "grpc.service_config": JSON.stringify({ loadBalancingConfig: [{ round_robin: {} }] }),
    "grpc.enable_retries": 0,
  };
}
