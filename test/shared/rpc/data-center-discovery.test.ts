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

test("both data-center clients follow Redis leases while retaining their existing client objects", async (t) => {
  const redis = await temporaryRedis(t);
  if (!redis) return;
  const previous = { config: env.config, redis: prodDeps.redis };
  loadEnv({ env: "prod", data_center_token: "isolated-token", data_center_timeout_ms: 1200 });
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
  const gateway = await getDataCenterClient();
  const storage = await getGogameStorageClient();
  assert.equal((await gateway.getValue<{ value: string }>({})).value, "first");
  assert.deepEqual(await storage.call("probe"), { node: "first", token: "isolated-token" });
  assert.deepEqual(calls, ["value:first", "storage:first"]);
  await redis.del(key(1));
  await register(2, second);
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if ((await gateway.getValue<{ value: string }>({}).catch(() => null))?.value === "second")
      break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.equal(calls.at(-1), "value:second");
  assert.equal(await getDataCenterClient(), gateway);
  assert.equal(await getGogameStorageClient(), storage);
  for (;;) {
    const result = await storage.call<{ node: string }>("probe").catch(() => null);
    if (result?.node === "second") break;
    assert.ok(Date.now() < deadline, "storage client did not adopt the live lease");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  await redis.del(key(2));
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
