import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../../fixtures/hot-history.mts";
import { createScratchTickets } from "../../../../cache/game-server/scratch-tickets.ts";
import { GglMjhlGame } from "../../../../game-server/src/games/ggl-mjhl/GglMjhlGame.ts";
import { GglQueenGame } from "../../../../game-server/src/games/ggl-queen/GglQueenGame.ts";
import { ERROR } from "../../../../game-server/src/games/ggl-core/rules.ts";
import type {
  ScratchTicketService,
  ScratchRequest,
  ScratchServiceResult,
} from "../../../../game-server/src/games/ggl-core/engine-types.ts";
import type { ScratchMethod } from "../../../../game-server/src/games/ggl-core/entry-types.ts";

function fixture() {
  return historyFixture([
    fileURLToPath(new URL("../../../../game-server/src/games/ggl-core/engine.ts", import.meta.url)),
  ]);
}

for (const Game of [GglMjhlGame, GglQueenGame])
  test(
    "typed " +
      Game.name +
      " engine preserves the original credited pending ticket and queue while a save fails across replacement",
    async () => {
      const hot = fixture(),
        game = new Game(),
        table = game.createTable(700000, game.roomTypes[0], {});
      const session = { userId: 42, agentId: 7, wallet: 10000, inRoom: true };
      const resident: {
        tasks?: Map<string, unknown>;
        accounts?: Map<string, { pending: Map<string, object>; history: unknown[] }>;
      } = {};
      let release!: () => void,
        started!: () => void,
        debits = 0,
        credits = 0,
        saves = 0,
        reports = 0;
      const gate = new Promise<void>((resolve) => {
          release = resolve;
        }),
        began = new Promise<void>((resolve) => {
          started = resolve;
        });
      const wallet = {
        debit(player: typeof session, amount: number) {
          debits++;
          player.wallet -= amount;
          return { ok: true };
        },
        credit(player: typeof session, amount: number) {
          credits++;
          player.wallet += amount;
          return { ok: true };
        },
        async persist() {
          saves++;
          if (saves === 2) {
            started();
            await gate;
            throw Error("test save failed");
          }
        },
      };
      const tickets: ScratchTicketService = createScratchTickets({
        resident,
        draw: () => [1, 1, 1, ...Array<number>(17).fill(2)],
      });
      const runtime = { env: "dev" as const, wallet, scratchTickets: tickets, log: { error() {} } };
      table.recordUserCenter = () => {
        reports++;
      };
      const ctx = { table, session, runtime };
      try {
        hot.write(0);
        const old = (await hot.load(
          0,
          0,
        )) as typeof import("../../../../game-server/src/games/ggl-core/engine.ts");
        const accepted = old.scratchRequest(ctx, "reveal", {
          faceValue: 100,
          serialFull: "",
          revealMode: "RANDOM_BUY_REVEAL",
        });
        await began;
        const tasks = resident.tasks!,
          accounts = resident.accounts!,
          account = accounts.get("7:42")!,
          pending = account.pending;
        const [serial, ticket] = [...pending][0];
        assert.ok(ticket);
        assert.equal(debits, 1);
        assert.equal(credits, 1);
        assert.equal(session.wallet, 10100);
        hot.write(1);
        const next = (await hot.load(0, 1)) as typeof old;
        const retried = next.scratchRequest(ctx, "reveal", {
          serialFull: serial,
          revealMode: "SPECIFIED",
        });
        assert.equal(resident.tasks, tasks);
        assert.equal(resident.accounts, accounts);
        assert.equal(pending.get(serial), ticket);
        assert.equal(debits, 1);
        assert.equal(credits, 1);
        assert.equal(reports, 0);
        release();
        const first = await accepted,
          second = await retried;
        assert.equal(first.code, ERROR.STORAGE);
        assert.equal(second.code, 0);
        assert.equal(second.serialFull, serial);
        assert.equal(debits, 1);
        assert.equal(credits, 1);
        assert.equal(saves, 3);
        assert.equal(session.wallet, 10100);
        assert.equal(pending.size, 0);
        assert.equal(account.history.length, 1);
        assert.equal(reports, 1);
        assert.equal(tasks.size, 0);
        const history = await next.scratchHistory(ctx);
        assert.equal(history.winInfo.length, 1);
        assert.equal(resident.accounts!.get("7:42"), account);
        assert.equal(credits, 1);
      } finally {
        release();
        hot.close();
      }
    },
  );

test("typed scratch engine validates original buy boundaries before invoking the injected service and preserves report-confirmation behavior", async () => {
  const hot = fixture(),
    table = new GglMjhlGame().createTable(700000, 61, {}),
    session = { userId: 42, wallet: 10000, inRoom: true };
  let calls = 0,
    reports = 0,
    confirmed = true;
  const result = (): ScratchServiceResult => ({
    code: 0,
    serialFull: "paid",
    faceValue: 100,
    winAmount: 200,
    walletAmount: 10100,
    huMask: [1, 1, 1, ...Array<number>(17).fill(2)],
    huCount: 3,
    multiplier: 2,
    ...(confirmed ? { finalReportStored: true } : {}),
  });
  const invoke = async (_ctx: unknown, _body: ScratchRequest) => {
    calls++;
    return result();
  };
  const tickets: ScratchTicketService = {
    authoritative: true,
    state: invoke,
    reveal: invoke,
    search: invoke,
    purchase: invoke,
    async history() {
      return [];
    },
  };
  const runtime = { env: "prod" as const, scratchTickets: tickets, log: { error() {} } },
    ctx = { table, session, runtime };
  table.recordUserCenter = () => {
    reports++;
  };
  try {
    hot.write(0);
    const { scratchRequest, multiBet } = (await hot.load(
      0,
      0,
    )) as typeof import("../../../../game-server/src/games/ggl-core/engine.ts");
    for (const [method, body] of [
      ["reveal", { faceValue: "100", revealMode: "RANDOM_BUY_REVEAL" }],
      [
        "purchase",
        { faceValue: 100, purchaseMode: "FULL_BOOK", bookId7List: Array(6).fill("book") },
      ],
      ["purchase", { faceValue: 100, purchaseMode: "RANDOM_SINGLE", serialFulls: [] }],
      ["reveal", { kind: "ggl2", revealMode: "SPECIFIED", serialFull: "paid" }],
    ] as [ScratchMethod, ScratchRequest][]) {
      assert.notEqual((await scratchRequest(ctx, method, body)).code, 0);
    }
    assert.equal(calls, 0);
    assert.equal(reports, 0);
    session.inRoom = false;
    assert.notEqual(
      (await scratchRequest(ctx, "reveal", { faceValue: 100, revealMode: "RANDOM_BUY_REVEAL" }))
        .code,
      0,
    );
    assert.equal(calls, 0);
    const multi = await multiBet(ctx, {
      kind: "ggl1",
      faceValue: 100,
      serialFull: "",
      revealMode: "RANDOM_BUY_REVEAL",
    });
    assert.equal(multi.code, 0);
    assert.equal(multi.faceValue, 100);
    assert.equal(multi.gglKind, "GGL1");
    assert.equal(calls, 1);
    assert.equal(reports, 0);
    confirmed = false;
    assert.equal(
      (await scratchRequest(ctx, "reveal", { serialFull: "paid", revealMode: "SPECIFIED" })).code,
      0,
    );
    assert.equal(calls, 2);
    assert.equal(reports, 1);
    Object.assign(table, { closing: true });
    assert.notEqual(
      (
        await multiBet(ctx, {
          kind: "ggl1",
          faceValue: 100,
          serialFull: "",
          revealMode: "RANDOM_BUY_REVEAL",
        })
      ).code,
      0,
    );
    assert.equal(calls, 2);
  } finally {
    hot.close();
  }
});
