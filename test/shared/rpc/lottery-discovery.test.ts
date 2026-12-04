import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as grpc from "@grpc/grpc-js";
import { loadSync } from "@grpc/proto-loader";
import { env, loadEnv } from "../../../shared/rpc/env.ts";
import { prodDeps, setProdDeps } from "../../../shared/rpc/implementations/prod/prodDeps.ts";
import { closeLotteryClients, getLotteryClient } from "../../../shared/rpc/utils/lotteryGrpc.ts";
import { temporaryRedis } from "../../fixtures/temporary-redis.ts";

test("lottery discovers its Redis write owner and refuses ambiguous registrations", async (t) => {
  const redis = await temporaryRedis(t);
  if (!redis) return;
  const previous = { config: env.config, redis: prodDeps.redis };
  loadEnv({ env: "prod", lottery_timeout_ms: 1200 });
  setProdDeps({ redis });
  t.after(async () => {
    await closeLotteryClients();
    setProdDeps({ redis: previous.redis });
    loadEnv(previous.config);
  });

  const proto = fileURLToPath(new URL("../../../shared/rpc/proto/lottery.proto", import.meta.url));
  const { LotteryService } = grpc.loadPackageDefinition(loadSync(proto)).lottery as Record<
    string,
    grpc.ServiceClientConstructor
  >;
  const bets: number[] = [];
  async function listen(node: number) {
    const server = new grpc.Server();
    server.addService(LotteryService.service, {
      GetBalance(_request, reply) {
        reply(null, { code: node });
      },
      Bet(_request, reply) {
        bets.push(node);
        reply(null, { code: node });
      },
    });
    const port = await new Promise<number>((resolve, reject) =>
      server.bindAsync("127.0.0.1:0", grpc.ServerCredentials.createInsecure(), (err, port) =>
        err ? reject(err) : resolve(port),
      ),
    );
    t.after(() => server.forceShutdown());
    return port;
  }
  const first = await listen(1);
  const second = await listen(2);
  const key = (id: number) => "/grpc/registry/go-lottery/go-lottery-" + id;
  const register = (id: number, port: number) =>
    redis.set(
      key(id),
      JSON.stringify({ name: "go-lottery", addr: "127.0.0.1", port, id }),
      "EX",
      45,
    );
  await register(1, first);
  await register(10, first);
  await redis.set(
    "/grpc/registry/fg-lottery/fg-lottery-2",
    JSON.stringify({ name: "fg-lottery", addr: "127.0.0.1", port: second, id: 2 }),
    "EX",
    45,
  );

  const client = await getLotteryClient(7);
  assert.equal((await client.getBalance({ userId: 1 })).code, 1);
  assert.equal((await client.bet({})).code, 1);
  await register(2, second);
  async function waitFor(predicate: () => Promise<boolean>) {
    const deadline = Date.now() + 12000;
    do {
      if (await predicate()) return;
      await delay(150);
    } while (Date.now() < deadline);
    assert.fail("the lottery client did not adopt the new Redis registration state");
  }
  const balance = () => client.getBalance({ userId: 1 });
  await waitFor(async () => (await balance().catch(() => null)) === null);
  await assert.rejects(client.bet({}), (error: grpc.ServiceError) =>
    [grpc.status.UNAVAILABLE, grpc.status.DEADLINE_EXCEEDED].includes(error.code),
  );
  assert.deepEqual(bets, [1]);

  await redis.del(key(1), key(10));
  await waitFor(async () => (await balance().catch(() => null))?.code === 2);
  assert.equal(await getLotteryClient(7), client);
  assert.equal((await client.bet({})).code, 2);
  assert.deepEqual(bets, [1, 2]);
});
