import test from "node:test";
import assert from "node:assert/strict";
import { ticketFixture } from "../../../fixtures/hot-tickets.mts";
import mj from "../../../../game-server/src/games/ggl-mjhl/config.ts";
import queen from "../../../../game-server/src/games/ggl-queen/config.ts";
import { createScratchTable } from "../../../../game-server/src/games/ggl-core/engine.ts";
import type {
  ScratchRpcContext,
  ScratchRpcGateway,
  ScratchRpcInput,
  ScratchRpcOperation,
  ScratchRpcResponse,
  ScratchRpcResident,
} from "../../../../game-server/src/games/ggl-core/rpc-ticket-types.ts";

const ownerKey = Symbol.for("gogame.scratch.rpc.tasks.v1");
function fixture(config: typeof mj | typeof queen, roomType: number) {
  const calls: { operation: ScratchRpcOperation; input: ScratchRpcInput }[] = [];
  const claimed = new Map<string, ScratchRpcResponse>();
  let payments = 0;
  const common: ScratchRpcGateway = {
    async scratch(operation, input) {
      calls.push({ operation, input: structuredClone(input) });
      if (operation === "state")
        return {
          code: 0,
          pendingTickets: [],
          denominations: config.denominations,
          winMultipliers: config.winMultipliers,
        };
      assert.equal(operation, "reveal");
      const serial = input.serialFull!;
      if (!claimed.has(serial)) {
        payments++;
        claimed.set(serial, {
          code: 0,
          serialFull: serial,
          faceValue: 100,
          huMask: Array(20).fill(2),
          huCount: 0,
          multiplier: 0,
          winAmount: 0,
          gglKind: roomType === 63 ? "GGL2" : "GGL1",
          purchaseRoomId: 61010026,
          claimedAt: 1800000000000,
          finalReportStored: true,
        });
      }
      return claimed.get(serial)!;
    },
  };
  const table = createScratchTable(61010026, roomType, { game_type: 1004 }, config);
  const ctx: ScratchRpcContext = {
    table: { ...table, cfg: { ...table.cfg, finance_level: 1 } },
    session: { agentId: 7, userId: 42, currency: "CNY", wallet: 1000 },
    runtime: { env: "prod", wallet: { guardExternalMoney() {}, async load() {} } },
  };
  return {
    common,
    calls,
    ctx,
    claimed,
    payments: () => payments,
    routes: {
      resolve: () => ({
        gameType: 1004,
        roomType,
        number: 91000 + roomType,
        symbol: "test",
        state: 1,
        isFrozen: 0,
      }),
    },
    owner: () => (common as ScratchRpcResident)[ownerKey]!,
  };
}

for (const [name, config, roomType] of [
  ["mj", mj, 61],
  ["queen", queen, 63],
] as const) {
  test(
    name +
      ": a lost reveal acknowledgement retains the original account queue and confirmation request across hot replacement",
    async () => {
      const f = ticketFixture(),
        x = fixture(config, roomType);
      try {
        f.write(0);
        const old: typeof import("../../../../game-server/src/games/ggl-core/rpc-tickets.ts") =
          await f.load("ggl-core/rpc-tickets.ts", 0);
        const a = old.createRpcScratchTickets(x.common, { routes: x.routes }),
          invoke = x.common.scratch;
        let release!: () => void,
          notify!: () => void,
          lost = true;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
          }),
          paid = new Promise<void>((resolve) => {
            notify = resolve;
          });
        x.common.scratch = async (operation, input) => {
          const result = await invoke(operation, input);
          if (operation === "reveal" && lost) {
            lost = false;
            notify();
            await gate;
            throw Object.assign(Error("lost reveal acknowledgement"), { uncertain: true, code: 4 });
          }
          return result;
        };
        const body = { revealMode: "SPECIFIED", serialFull: "original-owned" };
        const original = a.reveal(x.ctx, body);
        await paid;
        assert.equal(x.payments(), 1);
        const owner = x.owner(),
          tasks = owner.tasks,
          counts = owner.pendingCounts;
        f.write(1);
        const next: typeof old = await f.load("ggl-core/rpc-tickets.ts", 1),
          b = next.createRpcScratchTickets(x.common, { routes: x.routes });
        const queued = b.state(x.ctx);
        body.serialFull = "changed-after-admission";
        assert.equal(x.owner(), owner);
        assert.equal(owner.tasks, tasks);
        assert.equal(owner.pendingCounts, counts);
        assert.equal(owner.pendingTotal, 2);
        release();
        const result = await original;
        await queued;
        assert.equal(result.serialFull, "original-owned");
        assert.equal(result.finalReportStored, true);
        assert.equal(x.payments(), 1);
        assert.deepEqual(
          x.calls.map((call) => call.operation),
          ["reveal", "state", "reveal", "state"],
        );
        assert.deepEqual(x.calls[0].input, x.calls[2].input);
        assert.equal("serialFull" in x.calls[1].input, false);
        assert.equal(owner.pendingTotal, 0);
        assert.equal(owner.tasks.size, 0);
        assert.equal(owner.pendingCounts.size, 0);
      } finally {
        f.close();
      }
    },
  );

  test(
    name +
      ": an identity change during wallet loading rejects the result and releases the original resident counter",
    async () => {
      const f = ticketFixture(),
        x = fixture(config, roomType);
      try {
        f.write(0);
        const module: typeof import("../../../../game-server/src/games/ggl-core/rpc-tickets.ts") =
          await f.load("ggl-core/rpc-tickets.ts", 0);
        const service = module.createRpcScratchTickets(x.common, { routes: x.routes });
        let release!: () => void, notify!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
          }),
          loading = new Promise<void>((resolve) => {
            notify = resolve;
          });
        x.ctx.runtime.wallet.load = async () => {
          notify();
          await gate;
        };
        const reading = service.state(x.ctx);
        await loading;
        x.ctx.session.currency = "USD";
        release();
        await assert.rejects(reading, /刷新钱包/);
        assert.equal(x.calls.length, 1);
        assert.equal(x.calls[0].input.currency, "CNY");
        const owner = x.owner();
        assert.equal(owner.pendingTotal, 0);
        assert.equal(owner.tasks.size, 0);
        assert.equal(owner.pendingCounts.size, 0);
        x.ctx.runtime.wallet.load = async () => {};
        assert.equal((await service.state(x.ctx)).code, 0);
        assert.equal(x.calls[1].input.currency, "USD");
        assert.equal(owner.pendingTotal, 0);
      } finally {
        f.close();
      }
    },
  );
}
