import type { PlayerSession, GameRuntime, RoomState } from "../../../shared/types";
import test from "node:test";
import assert from "node:assert/strict";
import { HoldemGame } from "../../../game-server/src/games/holdem/HoldemGame";
import { fixtureGameContext } from "../../fixtures/game-context";
import { createAuthoritativeWallet } from "../../../game-server/src/wallet/authoritative";
import { createRegistry } from "../../../game-server/src/registry";

test("seat ticks keep asynchronous gameplay inside one authoritative transaction", async () => {
  for (const failed of [false, true]) {
    {
      const game = new HoldemGame(),
        registry = createRegistry(),
        sent = [],
        requests = [];
      let stored = { balance: 1000, revision: 0, carry: null, ttlMs: 0 };
      const common = {
        async cashRead() {
          return structuredClone(stored);
        },
        async cashApply(request) {
          requests.push(structuredClone(request));
          assert.equal(request.accounts[0].revision, stored.revision);
          for (const step of request.steps) {
            if (step.kind === "reserve")
              stored.carry = {
                amount: step.amount,
                token: step.token,
                tableKey: step.tableKey,
                revision: 1,
              };
            else if (step.kind === "carryDelta") {
              stored.balance += step.amount;
              stored.carry.amount += step.amount;
              stored.carry.revision++;
            } else assert.fail("unexpected step " + step.kind);
          }
          stored.revision++;
          stored.ttlMs = 300000;
          return { accounts: [{ ...request.accounts[0], ...structuredClone(stored) }] };
        },
      };
      const wallet = createAuthoritativeWallet({ common }),
        session: PlayerSession = { userId: 42, agentId: 7, currency: "CNY", authenticated: true },
        runtime: GameRuntime = { registry, wallet };
      registry.bind({}, session);
      await wallet.load(session);
      const table: RoomState = {
          roomId: 700001,
          roomType: 19,
          gameId: "holdem",
          kind: "normal",
          cfg: { robot_behavior: { joinProbability: 0, leaveProbability: 0 } },
          createdAt: Date.now(),
          expiresAt: Date.now() + 28800000,
          carryMin: 100,
          members: [],
          observers: [],
          currentInning: 1,
        },
        member = { uid: 42, pos: 0, point: 0, state: 2, bot: false };
      table.agentId = 7;
      table.members = [member];
      table.phase = "playing";
      table.hand = { original: true };
      table.botTarget = 0;
      registry.setTable(table.roomId, table, 7, "holdem");
      await wallet.run(() => wallet.reserveCarry(session, member, table, 500), runtime);
      let release, started;
      const gate = new Promise<any>((resolve: (value?: any) => void) => {
          release = resolve;
        }),
        entered = new Promise<any>((resolve: (value?: any) => void) => {
          started = resolve;
        });
      game.playTick = async () => {
        member.point -= 100;
        started();
        await gate;
        if (failed) throw Error("gameplay failed");
        table.phase = "completed";
        wallet.deliver(() => sent.push("confirmed"));
      };
      const ctx = { table, runtime, io: { broadcast() {}, forEachPlayer() {} } },
        running = wallet.run(() => game.tick(fixtureGameContext(ctx)), runtime);
      await entered;
      assert.equal(requests.length, 1);
      assert.deepEqual(sent, []);
      release();
      if (failed) await assert.rejects(running, /gameplay failed/);
      else await running;
      assert.equal(requests.length, failed ? 1 : 2);
      assert.equal(stored.balance, failed ? 1000 : 900);
      assert.equal(member.point, failed ? 500 : 400);
      assert.equal(table.phase, failed ? "playing" : "completed");
      assert.deepEqual(sent, failed ? [] : ["confirmed"]);
    }
  }
});
