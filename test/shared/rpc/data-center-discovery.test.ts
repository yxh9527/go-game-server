import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as grpc from "@grpc/grpc-js";
import { loadSync } from "@grpc/proto-loader";
import { temporaryRedis } from "../../fixtures/temporary-redis.ts";
import { env, loadEnv } from "../../../shared/rpc/env.ts";
import { prodDeps, setProdDeps } from "../../../shared/rpc/implementations/prod/prodDeps.ts";
import {
  closeDataCenterClient,
  getDataCenterClient,
} from "../../../shared/rpc/utils/dataCenterGrpc.ts";
import {
  closeGogameStorageClient,
  getGogameStorageClient,
} from "../../../shared/rpc/utils/gogameStorageGrpc.ts";

test("both data-center channels pick one random Redis node and reselect after its lease disappears", async (t) => {
  const redis = await temporaryRedis(t);
  if (!redis) return;
  const previous = { config: env.config, redis: prodDeps.redis };
  loadEnv({
    env: "prod",
    data_center: "127.0.0.1:1",
    dataCenter: "127.0.0.1:2",
    data_center_token: "isolated-token",
    data_center_timeout_ms: 1200,
  });
  setProdDeps({ redis });
  t.after(() => {
    closeDataCenterClient();
    closeGogameStorageClient();
    setProdDeps({ redis: previous.redis });
    loadEnv(previous.config);
  });
  const proto = fileURLToPath(new URL("../../../shared/rpc/proto/", import.meta.url));
  const services = grpc.loadPackageDefinition(
    loadSync([path.join(proto, "datacenter.proto"), path.join(proto, "gogame.proto")], {
      includeDirs: [proto],
    }),
  ).datacenter as Record<string, grpc.ServiceClientConstructor>;
  const calls: string[] = [];
  async function listen(label: string) {
    const server = new grpc.Server();
    server.addService(services.DataCenterService.service, {
      GetValue(_req, reply) {
        calls.push("value:" + label);
        reply(null, { value: label });
      },
    });
    server.addService(services.GogameStorageService.service, {
      Call(req, reply) {
        calls.push("storage:" + label);
        reply(null, {
          payload: JSON.stringify({
            node: label,
            token: req.metadata.get("x-gogame-storage-token")[0],
          }),
        });
      },
    });
    const port = await new Promise<number>((resolve, reject) =>
      server.bindAsync("127.0.0.1:0", grpc.ServerCredentials.createInsecure(), (err, bound) =>
        err ? reject(err) : resolve(bound),
      ),
    );
    t.after(() => server.forceShutdown());
    return port;
  }
  const first = await listen("first"),
    second = await listen("second");
  const key = (id: number) => "/grpc/registry/go-datacenter/go-datacenter-" + id;
  const register = (id: number, port: number) =>
    redis.set(
      key(id),
      JSON.stringify({ name: "go-datacenter", addr: "127.0.0.1", port, id }),
      "EX",
      45,
    );
  await redis.set(key(0), "{invalid", "EX", 45);
  await redis.set(
    "/grpc/registry/fg-datacenter/fg-datacenter-1",
    JSON.stringify({
      name: "fg-datacenter",
      addr: "127.0.0.1",
      port: second,
      id: 1,
    }),
    "EX",
    45,
  );
  await register(1, first);
  await register(2, second);
  // Select the last address in the resolver's sorted list. Round-robin or
  // always choosing the first address would fail the checks below.
  t.mock.method(Math, "random", () => 0.99);
  const selected = String(first) > String(second) ? "first" : "second";
  const remaining = selected === "first" ? "second" : "first";
  const gateway = await getDataCenterClient();
  const storage = await getGogameStorageClient();
  for (let i = 0; i < 4; i++) {
    assert.equal((await gateway.getValue<{ value: string }>({})).value, selected);
    assert.deepEqual(await storage.call("probe"), { node: selected, token: "isolated-token" });
  }
  assert.equal(calls.length, 8);
  await redis.del(key(selected === "first" ? 1 : 2));
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if ((await gateway.getValue<{ value: string }>({}).catch(() => null))?.value === remaining)
      break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.equal(calls.at(-1), "value:" + remaining);
  assert.equal(await getDataCenterClient(), gateway);
  assert.equal(await getGogameStorageClient(), storage);
  for (;;) {
    const result = await storage.call<{ node: string }>("probe").catch(() => null);
    if (result?.node === remaining) break;
    assert.ok(Date.now() < deadline, "storage client did not adopt the live lease");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  await redis.del(key(remaining === "first" ? 1 : 2));
  const removalDeadline = Date.now() + 12000;
  while (Date.now() < removalDeadline) {
    try {
      await gateway.getValue({});
    } catch (error) {
      assert.ok(
        [grpc.status.UNAVAILABLE, grpc.status.DEADLINE_EXCEEDED].includes(
          (error as grpc.ServiceError).code,
        ),
      );
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.fail("gateway kept routing to an instance after its lease disappeared");
});
