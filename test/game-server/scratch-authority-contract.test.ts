import test from "node:test";
import assert from "node:assert/strict";
import { createRpcScratchTickets } from "../../game-server/src/core/scratch/rpc-tickets";
import type { ScratchRpcContext } from "../../game-server/src/core/scratch/types";
import { createGameRouteIndex } from "../../shared/rpc/game-routes";
import { ERROR } from "../../game-server/src/core/scratch/rules";
import config from "../../game-server/src/games/ggl-mjhl/config";
import queen from "../../game-server/src/games/ggl-queen/config";
import mjRules from "../../game-server/src/games/ggl-mjhl/rules";
import queenRules, { queenCandidates } from "../../game-server/src/games/ggl-queen/rules";
import { countedSymbolFace, hitCountPrizes, reelTickets } from "../../game-server/src/core/scratch/ticket-rules";
import { createHash } from "node:crypto";

function fixture(game: typeof config | typeof queen = config, ticketRules = game.ticketKind === "ggl1" ? mjRules : queenRules) {
  const roomType = game.roomTypes[0], kind = game.ticketKind;
  const calls = [],
    routes = createGameRouteIndex([
      { gameType: 1004, roomType, number: 91000 + roomType, symbol: game.id, state: 1, isFrozen: 0 },
    ]);
  const common = {
    async scratch(operation, input) {
      calls.push({ operation, input: structuredClone(input) });
      if (operation === "state")
        return {
          code: 0,
          pendingTickets: [],
          denominations: game.denominations,
          winMultipliers: game.winMultipliers,
        };
      if (operation === "allocate")
        return { code: 0, matchedSerials: [`${kind}-261110-0000001-01-7`] };
      if (operation === "issue") {
        const refs = input.refs || [];
        const serials =
          input.purchaseMode === "FULL_BOOK"
            ? refs.flatMap((ref: string) =>
                Array.from({ length: 20 }, (_, i) => {
                  const prefix = `${ref}-${String(i + 1).padStart(2, "0")}`;
                  return `${prefix}-${createHash("sha256").update(prefix).digest()[0] % 10}`;
                }),
              )
            : refs;
        return {
          code: 0,
          newTickets: serials.map((serialFull: string) => ({
            serialFull,
            faceValue: input.faceValue,
            gglKind: kind.toUpperCase(),
          })),
        };
      }
      if (operation === "reveal") {
        assert.ok(Array.isArray(input.candidates) && input.candidates.length >= 2);
        assert.ok(input.candidates.every((candidate) => candidate.tickets?.[0]?.serialFull === input.serialFull));
        const lose =
          input.candidates.find((candidate) => candidate.id === "lose" || candidate.mode === "PLAYER_LOSE") ||
          input.candidates[0];
        const mask = lose.tickets[0].huMask.slice();
        const huCount = mask.filter((symbol: number) => symbol === game.winSymbol).length;
        const multiplier = huCount ? game.winMultipliers[huCount - 1] : 0;
        const faceValue = Number(input.faceValue) || 100;
        return {
          code: 0,
          serialFull: input.serialFull,
          faceValue,
          huMask: mask,
          huCount,
          multiplier,
          winAmount: faceValue * multiplier,
          prizeTier: huCount ? "NORMAL" : "NONE",
          gglKind: kind.toUpperCase(),
          purchaseRoomId: 61010026,
          claimedAt: Date.now(),
        };
      }
      assert.fail("unexpected scratch operation");
    },
  };
  const ctx = {
    table: {
      gameId: game.id,
      kind: game.kind,
      roomIndex: game.defaultRoomIndex,
      roomId: 61010026,
      gameRoomId: 62010026,
      roomType,
      cfg: {
        game_type: 1004,
        game_number: roomType === 61 ? 91061 : 91063,
        finance_level: 1,
        state: 1,
        game_room_config_id: game.defaultConfigId,
        room_index: game.defaultRoomIndex,
      },
      config: game,
      ticketRules,
    },
    session: { agentId: 7, userId: 42, currency: "CNY", wallet: 1000 },
    runtime: { env: "prod", wallet: { guardExternalMoney() {}, async load() {} } },
  } satisfies ScratchRpcContext;
  return { common, ctx, calls, service: createRpcScratchTickets(common, { routes }) };
}
test("production ticket adapter purchases without pool candidates and reveals with reel candidates", async () => {
  const f = fixture();
  const result = await f.service.reveal(f.ctx, {
    revealMode: "RANDOM_BUY_REVEAL",
    serialFull: "",
    faceValue: 100,
  });
  assert.equal(result.code, 0);
  assert.deepEqual(
    f.calls.map((c) => c.operation),
    ["state", "allocate", "issue", "reveal"],
  );
  const issue = f.calls.find((c) => c.operation === "issue").input;
  assert.equal(issue.gameId, 91061);
  assert.equal(issue.candidates, undefined);
  assert.equal(issue.faceValue, 100);
  const reveal = f.calls.find((c) => c.operation === "reveal").input;
  assert.equal(reveal.candidates.length, 3);
  for (const candidate of reveal.candidates) {
    assert.equal(candidate.tickets[0].huMask.length, 20);
    assert.equal(candidate.tickets[0].reelVersion.length, 64);
    assert.equal(candidate.tickets[0].serialFull, reveal.serialFull);
    assert.equal("strips" in candidate.tickets[0], false);
  }
  assert.equal(f.calls.at(-1).input.userId, 42);
});

test("issuance and reveal use this game's trusted schedule, never the caller's proposed payout", async () => {
  const rules = {
    ...queen,
    denominations: [300],
    winSymbol: 11,
    reelProfile: { rows: 4, strips: Array.from({ length: 5 }, () => [11, 11, 11, 11, 2, 2, 2, 2]) },
    winMultipliers: [7, ...Array<number>(19).fill(0)], // Only a single hit wins.
  };
  const f = fixture(rules, reelTickets(
    countedSymbolFace(20, 1, 11), hitCountPrizes({ big: 7, huge: 35, super: 50 }),
  )(queenCandidates));
  const serial = "ggl2-261110-0000001-01-7";
  await f.service.purchase(f.ctx, {
    purchaseMode: "RANDOM_SINGLE", serialFulls: [serial], faceValue: 300,
    winSymbol: 1, denominations: [100], winMultipliers: [10000],
  });
  const issue = f.calls.find((call) => call.operation === "issue").input;
  assert.equal(issue.gameId, 91063);
  assert.equal(issue.kind, "ggl2");
  assert.equal("winMultipliers" in issue, false);
  assert.equal(issue.candidates, undefined);
  const invoke = f.common.scratch;
  let multiplier = 7;
  let revealMask: number[] | undefined;
  f.common.scratch = async (operation, input) => {
    const result = await invoke(operation, input);
    if (operation === "reveal") {
      const win = input.candidates.find((candidate) => candidate.id === "win");
      revealMask = win.tickets[0].huMask.slice();
      assert.equal(revealMask.filter((n) => n === 11).length, 1);
      const version = createHash("sha256").update(JSON.stringify({
        profile: rules.reelProfile, winMultipliers: rules.winMultipliers, winSymbol: rules.winSymbol,
      })).digest("hex");
      assert.equal(win.tickets[0].reelVersion, version);
      Object.assign(result, {
        faceValue: 300, huMask: revealMask, huCount: 1, multiplier, winAmount: 300 * multiplier, prizeTier: "BIG",
      });
    }
    if (operation === "state") {
      Object.assign(result, {
        pendingTickets: [{ serialFull: serial, faceValue: 300, gglKind: "GGL2" }],
      });
    }
    return result;
  };
  const reveal = { revealMode: "SPECIFIED", serialFull: serial, multiplier: 10000 };
  assert.equal((await f.service.reveal(f.ctx, reveal)).winAmount, 2100);
  multiplier = 10000;
  await assert.rejects(f.service.reveal(f.ctx, reveal), /disagrees with the paid ticket/);
});

test("a stale authority payout schedule rejects a purchase before allocation or debit", async () => {
  const f = fixture();
  f.ctx.table.config = { ...config, winMultipliers: Array<number>(20).fill(2) };
  await assert.rejects(f.service.reveal(f.ctx, {
    revealMode: "RANDOM_BUY_REVEAL", serialFull: "", faceValue: 100,
  }), /state disagrees/);
  assert.deepEqual(f.calls.map((c) => c.operation), ["state"]);
});
test("an uncertain purchase queries authority first and retries the identical private plan", async () => {
  const f = fixture(),
    invoke = f.common.scratch;
  let first = true;
  f.common.scratch = async (...args) => {
    const result = await invoke(...args);
    if (args[0] === "issue" && first) {
      first = false;
      throw Object.assign(new Error("lost ack"), { uncertain: true, code: 4 });
    }
    return result;
  };
  await f.service.reveal(f.ctx, {
    revealMode: "RANDOM_BUY_REVEAL",
    serialFull: "",
    faceValue: 100,
  });
  const requests = f.calls.filter((c) => c.operation === "issue");
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].input, requests[1].input);
  const index = f.calls.findIndex((c) => c.operation === "issue");
  assert.equal(f.calls[index + 1].operation, "state");
});
test("private state cannot leak future masks and claimed rewards must match the original ticket rule", async () => {
  const f = fixture(),
    invoke = f.common.scratch;
  f.common.scratch = async (...args) => {
    const result = await invoke(...args);
    if (args[0] === "state")
      result.pendingTickets = [
        { serialFull: "owned", faceValue: 100, gglKind: "GGL1", winAmount: 10000 },
      ];
    return result;
  };
  await assert.rejects(
    () => f.service.state(f.ctx),
    (e: any) => e.code === ERROR.STORAGE,
  );
  f.common.scratch = async (...args) => {
    const result = await invoke(...args);
    if (args[0] === "state")
      result.pendingTickets = [{ serialFull: "owned", faceValue: 100, gglKind: "GGL1" }];
    if (args[0] === "reveal") result.winAmount = 10000;
    return result;
  };
  await assert.rejects(
    () => f.service.reveal(f.ctx, { revealMode: "SPECIFIED", serialFull: "owned" }),
    (e: any) => e.code === ERROR.STORAGE,
  );
});

test("one account admits at most eight scratch tasks and rejects extra purchases before generating private plans or charging", async () => {
  const f = fixture(),
    invoke = f.common.scratch;
  let release,
    active = 0,
    maxActive = 0;
  const gate = new Promise<any>((resolve: (value?: any) => void) => {
    release = resolve;
  });
  f.common.scratch = async (...args) => {
    active++;
    maxActive = Math.max(maxActive, active);
    try {
      await gate;
      return await invoke(...args);
    } finally {
      active--;
    }
  };
  const tasks = Array.from({ length: 8 }, () =>
    f.service.reveal(f.ctx, { revealMode: "RANDOM_BUY_REVEAL", serialFull: "", faceValue: 100 }),
  );
  await new Promise<any>((resolve: (value?: any) => void) => setImmediate(resolve));
  assert.equal(active, 1);
  assert.equal(f.calls.length, 0);
  for (let n = 0; n < 40; n++)
    await assert.rejects(
      f.service.reveal(f.ctx, { revealMode: "RANDOM_BUY_REVEAL", serialFull: "", faceValue: 100 }),
      (error: any) => error.code === ERROR.STORAGE && error.message.includes("稍后重试"),
    );
  assert.equal(f.calls.length, 0, "rejected queued requests reached authority");
  const owner = f.common[Symbol.for("gogame.scratch.rpc.tasks.v1")];
  assert.equal(owner.pendingTotal, 8);
  assert.equal(owner.pendingCounts.size, 1);
  assert.equal(owner.tasks.size, 1);
  release();
  await Promise.all(tasks);
  assert.equal(maxActive, 1);
  assert.equal(f.calls.filter((call) => call.operation === "issue").length, 8);
  assert.equal(owner.pendingTotal, 0);
  assert.equal(owner.pendingCounts.size, 0);
  assert.equal(owner.tasks.size, 0);
});

test("recreated scratch adapters share the same admission count and rejected tasks do not hold later tasks forever", async () => {
  const f = fixture(),
    routes = createGameRouteIndex([
      { gameType: 1004, roomType: 61, number: 91061, symbol: "test-mj", state: 1, isFrozen: 0 },
    ]);
  const second = createRpcScratchTickets(f.common, { routes }),
    invoke = f.common.scratch;
  let release;
  const gate = new Promise<any>((resolve: (value?: any) => void) => {
    release = resolve;
  });
  let failures = 3;
  f.common.scratch = async (...args) => {
    await gate;
    if (failures-- > 0)
      throw Object.assign(new Error("definite storage failure"), { businessCode: 7 });
    return invoke(...args);
  };
  const tasks = Array.from({ length: 8 }, (_, index) =>
    (index % 2 ? second : f.service).state(f.ctx),
  );
  // Attach rejection handlers while the tasks are still pending.
  const completed = Promise.allSettled(tasks);
  await assert.rejects(second.state(f.ctx), (error: any) => error.code === ERROR.STORAGE);
  release();
  const results = await completed;
  assert.equal(results.filter((result) => result.status === "rejected").length, 3);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 5);
  const owner = f.common[Symbol.for("gogame.scratch.rpc.tasks.v1")];
  assert.equal(owner.pendingTotal, 0);
  assert.equal(owner.pendingCounts.size, 0);
  assert.equal(owner.tasks.size, 0);
  assert.equal((await second.state(f.ctx)).code, 0);
  assert.equal(owner.pendingTotal, 0);
});

test("global scratch admission bounds many account closures while preserving independent account progress", async () => {
  const f = fixture(),
    invoke = f.common.scratch;
  let release;
  const gate = new Promise<any>((resolve: (value?: any) => void) => {
    release = resolve;
  });
  f.common.scratch = async (...args) => {
    await gate;
    return invoke(...args);
  };
  const context = (userId) => ({ ...f.ctx, session: { ...f.ctx.session, userId } });
  const tasks = Array.from({ length: 256 }, (_, index) => f.service.state(context(index + 1)));
  const owner = f.common[Symbol.for("gogame.scratch.rpc.tasks.v1")];
  assert.equal(owner.pendingTotal, 256);
  assert.equal(owner.pendingCounts.size, 256);
  assert.equal(owner.tasks.size, 256);
  await assert.rejects(f.service.state(context(300)), (error: any) => error.code === ERROR.STORAGE);
  assert.equal(owner.pendingTotal, 256);
  release();
  await Promise.all(tasks);
  assert.equal(owner.pendingTotal, 0);
  assert.equal(owner.pendingCounts.size, 0);
  assert.equal(owner.tasks.size, 0);
  assert.equal((await f.service.state(context(300))).code, 0);
});

test("one slow scratch account does not block another and a wallet refresh failure releases its admission slot", async () => {
  const f = fixture(),
    invoke = f.common.scratch;
  let release;
  const gate = new Promise<any>((resolve: (value?: any) => void) => {
    release = resolve;
  });
  f.common.scratch = async (operation, input) => {
    if (input.userId === 42) await gate;
    return invoke(operation, input);
  };
  const old = f.service.state(f.ctx),
    other = { ...f.ctx, session: { ...f.ctx.session, userId: 43 } };
  assert.equal((await f.service.state(other)).code, 0);
  const owner = f.common[Symbol.for("gogame.scratch.rpc.tasks.v1")];
  assert.equal(owner.pendingTotal, 1);
  assert.equal(owner.pendingCounts.size, 1);
  release();
  await old;
  assert.equal(owner.pendingTotal, 0);
  f.ctx.runtime.wallet.load = async () => {
    throw Error("wallet refresh failed");
  };
  await assert.rejects(f.service.state(f.ctx), /wallet refresh failed/);
  assert.equal(owner.pendingTotal, 0);
  assert.equal(owner.pendingCounts.size, 0);
  assert.equal(owner.tasks.size, 0);
});

test("queued purchase captures the original face, mode and selected serial array before any caller mutation", async () => {
  const f = fixture(),
    invoke = f.common.scratch;
  let release,
    states = 0;
  const gate = new Promise<any>((resolve: (value?: any) => void) => {
    release = resolve;
  });
  f.common.scratch = async (...args) => {
    if (args[0] === "state" && ++states === 1) await gate;
    return invoke(...args);
  };
  const first = f.service.state(f.ctx);
  await new Promise<any>((resolve: (value?: any) => void) => setImmediate(resolve));
  const body = { faceValue: 100, purchaseMode: "RANDOM_SINGLE", serialFulls: ["original-serial"] };
  const purchase = f.service.purchase(f.ctx, body);
  body.faceValue = 200;
  body.purchaseMode = "FULL_BOOK";
  body.serialFulls[0] = "mutated-serial";
  body.serialFulls.push("added-serial");
  release();
  await first;
  assert.equal((await purchase).code, 0);
  const issued = f.calls.find((call) => call.operation === "issue").input;
  assert.equal(issued.faceValue, 100);
  assert.equal(issued.purchaseMode, "RANDOM_SINGLE");
  assert.deepEqual(issued.refs, ["original-serial"]);
  assert.equal(issued.candidates, undefined);
  assert.equal(f.common[Symbol.for("gogame.scratch.rpc.tasks.v1")].pendingTotal, 0);
});

test("search and reveal snapshots cannot be redirected by changing the caller request after admission", async () => {
  const f = fixture(),
    invoke = f.common.scratch,
    searches = [];
  f.common.scratch = async (operation, input) => {
    if (operation === "search") {
      searches.push(structuredClone(input));
      return { code: 0, matchedSerials: [] };
    }
    if (operation === "state")
      return {
        code: 0,
        pendingTickets: [{ serialFull: "original-owned", faceValue: 100, gglKind: "GGL1" }],
        denominations: config.denominations,
        winMultipliers: config.winMultipliers,
      };
    return invoke(operation, input);
  };
  const search = { searchType: "BOOK_TAIL", bookTail: "789", ticketTail: "" };
  const lookup = f.service.search(f.ctx, search);
  search.bookTail = "123";
  search.searchType = "SINGLE_TICKET";
  await lookup;
  assert.equal(searches[0].bookTail, "789");
  assert.equal(searches[0].searchType, "BOOK_TAIL");
  const body = { revealMode: "SPECIFIED", serialFull: "original-owned", faceValue: 100 };
  const reveal = f.service.reveal(f.ctx, body);
  body.serialFull = "foreign-owned";
  body.revealMode = "RANDOM_BUY_REVEAL";
  assert.equal((await reveal).serialFull, "original-owned");
  assert.equal(f.calls.filter((call) => call.operation === "issue").length, 0);
  assert.equal(f.calls.at(-1).input.serialFull, "original-owned");
  assert.equal(f.calls.at(-1).input.candidates.length, 3);
});

test("queued account or room changes reject before reaching authority and release the original account counter", async () => {
  for (const edit of [
    (ctx) => {
      ctx.session.userId = 43;
    },
    (ctx) => {
      ctx.session.currency = "USD";
    },
    (ctx) => {
      ctx.table.roomId++;
    },
    (ctx) => {
      ctx.table.cfg.finance_level++;
    },
  ]) {
    const f = fixture();
    const body = { revealMode: "RANDOM_BUY_REVEAL", serialFull: "", faceValue: 100 };
    const result = f.service.reveal(f.ctx, body);
    edit(f.ctx);
    await assert.rejects(
      result,
      (error: any) => error.code === ERROR.STORAGE && error.message.includes("已变化"),
    );
    assert.equal(f.calls.length, 0);
    const owner = f.common[Symbol.for("gogame.scratch.rpc.tasks.v1")];
    assert.equal(owner.pendingTotal, 0);
    assert.equal(owner.pendingCounts.size, 0);
    assert.equal(owner.tasks.size, 0);
  }
});

test("purchase and immediate reveal keep one reel and payout config across RPC waits even for mutable config inputs", async () => {
  const f = fixture(),
    invoke = f.common.scratch;
  f.ctx.table.config = {
    ...config,
    denominations: [...config.denominations],
    winMultipliers: [...config.winMultipliers],
    reelProfile: structuredClone(config.reelProfile),
  };
  const profile = structuredClone(f.ctx.table.config.reelProfile),
    version = createHash("sha256")
      .update(JSON.stringify({ profile, winMultipliers: config.winMultipliers, winSymbol: 1 }))
      .digest("hex");
  f.common.scratch = async (...args) => {
    const result = await invoke(...args);
    if (args[0] === "state") {
      // This case deliberately supplies mutable configuration to test the
      // accepted snapshot; the production profile remains read-only.
      (f.ctx.table.config.denominations as number[]).length = 0;
      (f.ctx.table.config.winMultipliers as number[]).fill(999);
      for (const strip of f.ctx.table.config.reelProfile.strips) (strip as number[]).fill(2);
    }
    return result;
  };
  const result = await f.service.reveal(f.ctx, {
    revealMode: "RANDOM_BUY_REVEAL",
    serialFull: "",
    faceValue: 100,
  });
  assert.equal(result.code, 0);
  const issue = f.calls.find((call) => call.operation === "issue").input;
  assert.equal(issue.candidates, undefined);
  const reveal = f.calls.find((call) => call.operation === "reveal").input;
  assert.ok(
    reveal.candidates.every((candidate) =>
      candidate.tickets.every((ticket) => ticket.reelVersion === version),
    ),
  );
  assert.ok(
    reveal.candidates
      .find((candidate) => candidate.mode === "PLAYER_WIN")
      .tickets[0].huMask.some((symbol) => symbol === 1),
  );
  assert.equal(f.calls.filter((call) => call.operation === "issue").length, 1);
  assert.equal(f.calls.filter((call) => call.operation === "reveal").length, 1);
});

test("state reply validates against its original config rather than a replacement installed while waiting", async () => {
  const f = fixture(),
    invoke = f.common.scratch;
  f.common.scratch = async (...args) => {
    const result = await invoke(...args);
    if (args[0] === "state")
      f.ctx.table.config = { ...config, denominations: [200], winMultipliers: [999] };
    return result;
  };
  assert.equal((await f.service.state(f.ctx)).code, 0);
});

test("a confirmed purchase cannot refresh the wallet of a different account if session identity changes in flight", async () => {
  const f = fixture(),
    invoke = f.common.scratch;
  let refreshes = 0;
  f.ctx.runtime.wallet.load = async () => {
    refreshes++;
  };
  f.common.scratch = async (...args) => {
    const result = await invoke(...args);
    if (args[0] === "issue") f.ctx.session.userId = 43;
    return result;
  };
  await assert.rejects(
    f.service.reveal(f.ctx, { revealMode: "RANDOM_BUY_REVEAL", serialFull: "", faceValue: 100 }),
    (error: any) => error.code === ERROR.STORAGE && error.message.includes("刷新钱包"),
  );
  assert.equal(refreshes, 0);
  assert.equal(f.calls.filter((call) => call.operation === "issue").length, 1);
  assert.ok(f.calls.every((call) => call.input.userId === 42));
  assert.equal(
    f.calls.some((call) => call.operation === "reveal"),
    false,
  );
  const owner = f.common[Symbol.for("gogame.scratch.rpc.tasks.v1")];
  assert.equal(owner.pendingTotal, 0);
  assert.equal(owner.pendingCounts.size, 0);
  assert.equal(owner.tasks.size, 0);
});

test("malformed or oversized request snapshots fail before occupying a queue slot or contacting authority", async () => {
  const f = fixture();
  for (const body of [
    null,
    [],
    { faceValue: {} },
    { faceValue: 1.5 },
    { serialFull: {} },
    { serialFull: "a".repeat(161) },
    { serialFulls: Array(101).fill("serial") },
    { bookId7List: [{}] },
  ])
    await assert.rejects(
      f.service.purchase(f.ctx, body),
      (error: any) => error.code === ERROR.INVALID,
    );
  assert.equal(f.calls.length, 0);
  const owner = f.common[Symbol.for("gogame.scratch.rpc.tasks.v1")];
  assert.equal(owner.pendingTotal, 0);
  assert.equal(owner.pendingCounts.size, 0);
  assert.equal(owner.tasks.size, 0);
});
