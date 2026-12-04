import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../../fixtures/hot-history.mts";
import { GglMjhlGame } from "../../../../game-server/src/games/ggl-mjhl/GglMjhlGame.ts";
import { GglQueenGame } from "../../../../game-server/src/games/ggl-queen/GglQueenGame.ts";
import { ERROR } from "../../../../game-server/src/games/ggl-core/rules.ts";
import type { DevelopmentScratchResident } from "../../../../cache/game-server/scratch-ticket-types.ts";

function fixture() {
  return historyFixture([
    fileURLToPath(new URL("../../../../cache/game-server/scratch-tickets.ts", import.meta.url)),
  ]);
}

for (const Game of [GglMjhlGame, GglQueenGame]) {
  test(
    Game.name +
      ": real inventory replacement retains a paid book and original outcomes while purchase persistence fails",
    async () => {
      const hot = fixture(),
        game = new Game(),
        table = game.createTable(700000, game.roomTypes[0], {});
      const resident: DevelopmentScratchResident = {},
        session = { userId: 42, agentId: 7, wallet: 10000 };
      let release!: () => void,
        notify!: () => void,
        debits = 0,
        credits = 0,
        saves = 0,
        oldDraws = 0,
        newDraws = 0;
      const gate = new Promise<void>((resolve) => {
          release = resolve;
        }),
        saving = new Promise<void>((resolve) => {
          notify = resolve;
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
          if (saves === 1) {
            notify();
            await gate;
            throw Error("test purchase save failed");
          }
        },
      };
      const ctx = { table, session, runtime: { env: "dev" as const, wallet } };
      try {
        hot.write(0);
        const old: typeof import("../../../../cache/game-server/scratch-tickets.ts") =
          await hot.load(0, 0);
        const a = old.createScratchTickets({
          resident,
          draw: () => {
            oldDraws++;
            return [1, 1, 1, ...Array<number>(17).fill(2)];
          },
        });
        const search = await a.search(ctx, { searchType: "BOOK_TAIL", bookTail: "789" }),
          book = search.matchedSerials[0];
        const purchase = a.purchase(ctx, {
          faceValue: 100,
          purchaseMode: "FULL_BOOK",
          bookId7List: [book],
        });
        const rejected = assert.rejects(purchase, /test purchase save failed/);
        await saving;
        const accounts = resident.accounts!,
          markets = resident.markets!,
          tasks = resident.tasks!,
          account = accounts.get("7:42")!;
        const pending = account.pending,
          offers = account.offers,
          history = account.history;
        const [serial, ticket] = [...pending][0],
          market = markets.get("7:" + ticket.kind)!;
        assert.equal(debits, 1);
        assert.equal(credits, 0);
        assert.equal(pending.size, 20);
        assert.equal(market.size, 20);
        assert.equal(offers.has(book), false);
        assert.equal(session.wallet, 8000);
        hot.write(1);
        const next: typeof old = await hot.load(0, 1);
        assert.notEqual(old.createScratchTickets, next.createScratchTickets);
        const b = next.createScratchTickets({
          resident,
          draw: () => {
            newDraws++;
            return Array<number>(20).fill(1);
          },
        });
        const queuedState = b.state(ctx),
          reveal = b.reveal(ctx, { serialFull: serial, revealMode: "SPECIFIED" });
        assert.equal(resident.accounts, accounts);
        assert.equal(resident.markets, markets);
        assert.equal(resident.tasks, tasks);
        assert.equal(account.pending, pending);
        assert.equal(account.offers, offers);
        assert.equal(pending.get(serial), ticket);
        release();
        await rejected;
        assert.equal((await queuedState).pendingTickets.length, 20);
        const result = await reveal;
        assert.equal(result.faceValue, 100);
        assert.equal(result.winAmount, 200);
        assert.equal(result.huCount, 3);
        assert.equal(session.wallet, 8200);
        assert.equal(debits, 1);
        assert.equal(credits, 1);
        assert.equal(saves, 2);
        assert.equal(oldDraws, 20);
        assert.equal(newDraws, 0);
        assert.equal(pending.size, 19);
        assert.equal(ticket.credited, true);
        assert.equal(ticket.complete, true);
        assert.equal(account.revealed.get(serial), ticket);
        assert.equal(history.length, 1);
        assert.equal(account.history.length, 1);
        assert.equal(
          (await a.reveal(ctx, { serialFull: serial, revealMode: "SPECIFIED" })).winAmount,
          200,
        );
        assert.equal(credits, 1);
        assert.equal(debits, 1);
        assert.equal(account.history.length, 1);
        assert.equal(tasks.size, 0);
        const records = await b.history(ctx);
        records[0].huMask[0] = 9;
        assert.equal(account.history[0].huMask[0], 1);
        assert.equal(ticket.huMask[0], 1);
      } finally {
        release?.();
        hot.close();
      }
    },
  );

  test(
    Game.name +
      ": declined purchase releases its market reservation and the next real inventory version can use the original offer",
    async () => {
      const hot = fixture(),
        game = new Game(),
        table = game.createTable(700000, game.roomTypes[0], {});
      const resident: DevelopmentScratchResident = {},
        session = { userId: 42, agentId: 7, wallet: 10000 };
      let debits = 0;
      const wallet = {
        debit(player: typeof session, amount: number) {
          if (++debits === 1) return { ok: false };
          player.wallet -= amount;
          return { ok: true };
        },
      };
      const ctx = { table, session, runtime: { env: "dev" as const, wallet } };
      try {
        hot.write(0);
        const old: typeof import("../../../../cache/game-server/scratch-tickets.ts") =
          await hot.load(0, 0);
        const a = old.createScratchTickets({ resident, draw: () => Array<number>(20).fill(2) });
        const search = await a.search(ctx, {
            searchType: "SINGLE_TICKET",
            bookTail: "123",
            ticketTail: "01",
          }),
          serial = search.matchedSerials[0];
        const request = { faceValue: 100, purchaseMode: "RANDOM_SINGLE", serialFulls: [serial] };
        await assert.rejects(
          a.purchase(ctx, request),
          (error: { code?: number }) => error.code === ERROR.BALANCE,
        );
        const account = resident.accounts!.get("7:42")!,
          market = [...resident.markets!.values()][0],
          offer = account.offers.get(serial)!;
        assert.equal(market.size, 0);
        assert.equal(account.pending.size, 0);
        assert.equal(session.wallet, 10000);
        assert.equal(resident.tasks!.size, 0);
        hot.write(1);
        const next: typeof old = await hot.load(0, 1),
          b = next.createScratchTickets({ resident, draw: () => Array<number>(20).fill(2) });
        assert.equal(account.offers.get(serial), offer);
        const result = await b.purchase(ctx, request);
        assert.equal(result.newTickets.length, 1);
        assert.equal(result.newTickets[0].serialFull, serial);
        assert.equal(debits, 2);
        assert.equal(session.wallet, 9900);
        assert.equal(account.pending.size, 1);
        assert.equal(market.size, 1);
        assert.equal(market.get(serial)!.owner, "7:42");
        assert.equal(account.offers.has(serial), false);
        assert.equal(resident.tasks!.size, 0);
      } finally {
        hot.close();
      }
    },
  );
}
