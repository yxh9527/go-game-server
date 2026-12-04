import assert from "node:assert/strict";
import test from "node:test";
import { createScratchTickets } from "../../../../cache/game-server/scratch-tickets";
import type { ScratchResponse } from "../../../../game-server/src/games/ggl-core/entry-types";
import * as gglMjhlModule from "../../../../game-server/src/games/ggl-mjhl/index";
import * as gglQueenModule from "../../../../game-server/src/games/ggl-queen/index";

for (const [name, className, type, kind] of [
  ["ggl-mjhl", "GglMjhlGame", 61, "ggl1"],
  ["ggl-queen", "GglQueenGame", 63, "ggl2"],
] as const)
  test(
    "typed " +
      name +
      " entry preserves its accepted ticket and queued leave through replacement without another debit or prize credit",
    async () => {
      let release!: () => void,
        started!: () => void,
        debits = 0,
        credits = 0;
      const gate = new Promise<void>((resolve) => {
          release = resolve;
        }),
        began = new Promise<void>((resolve) => {
          started = resolve;
        });
      const resident: { tasks?: Map<string, unknown> } = {},
        session = { userId: 42, agentId: 7, wallet: 10000, inRoom: true };
      const wallet = {
        debit(player: typeof session, amount: number) {
          debits++;
          player.wallet -= amount;
          return { ok: true };
        },
        async credit(player: typeof session, amount: number) {
          credits++;
          started();
          await gate;
          player.wallet += amount;
          return { ok: true };
        },
        async persist() {},
      };
      const runtime = {
        env: "dev" as const,
        wallet,
        scratchTickets: createScratchTickets({
          resident,
          draw: () => [1, 1, 1, ...Array<number>(17).fill(2)],
        }),
        log: { error() {} },
      };
      const sent: { id: number; body: unknown }[] = [];
      try {
        const { default: old } = (({ "ggl-mjhl": gglMjhlModule, "ggl-queen": gglQueenModule })[name]) as typeof import("../../../../game-server/src/games/ggl-mjhl/index");
        const table = old.createTable(700000, type, {}),
          config = table.config,
          profile = config.reelProfile;
        const ctx = {
          table,
          session,
          runtime,
          io: { broadcast() {}, send() {}, sendUser() {}, forEachPlayer() {} },
          send(id: number, body?: unknown) {
            sent.push({ id, body });
          },
        };
        const accepted = old.onMessage(ctx, 3701, {
          kind,
          faceValue: 100,
          revealMode: "RANDOM_BUY_REVEAL",
          serialFull: "",
        });
        await began;
        const tasks = resident.tasks,
          original = tasks!.get("7:42");
        assert.ok(original);
        const { default: next } = (({ "ggl-mjhl": gglMjhlModule, "ggl-queen": gglQueenModule })[name]) as typeof import("../../../../game-server/src/games/ggl-mjhl/index");
        assert.equal(table.config, config);
        assert.equal(table.config.reelProfile, profile);
        let left = false;
        const leaving = next.beforeLeave(ctx).then(() => {
          left = true;
        });
        assert.equal(session.inRoom, false);
        assert.equal(left, false);
        assert.equal(resident.tasks, tasks);
        assert.equal(debits, 1);
        assert.equal(credits, 1);
        assert.equal(session.wallet, 9900);
        release();
        await accepted;
        await leaving;
        assert.equal(left, true);
        assert.equal(session.wallet, 10100);
        assert.equal(debits, 1);
        assert.equal(credits, 1);
        const result = sent.find((message) => message.id === 3713)!.body as ScratchResponse & {
          serialFull: string;
          winAmount: number;
        };
        assert.equal(result.code, 0);
        assert.equal(result.winAmount, 200);
        assert.ok(result.serialFull);
        await next.onMessage(ctx, 3701, {
          kind,
          revealMode: "SPECIFIED",
          serialFull: result.serialFull,
        });
        assert.equal(debits, 1);
        assert.equal(credits, 1);
        assert.equal(session.wallet, 10100);
        await next.onMessage(ctx, 6121, {});
        const history = sent.at(-1)!.body as { gameRoomId: number; winInfo: unknown[] };
        assert.equal(history.gameRoomId, table.gameRoomId);
        assert.equal(history.winInfo.length, 1);
        assert.equal(tasks!.size, 0);
        assert.equal(table.config, config);
        assert.equal(table.config.reelProfile, profile);
      } finally {
        release();
      }
    },
  );
