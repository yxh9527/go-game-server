import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { signControl, verifyControl, requestControl } from "../../shared/tournament-control.ts";
import { historyFixture } from "../fixtures/hot-history.mts";
import { TOURNAMENT_DEDUP_TTL_MS } from "../../shared/tournament-idempotency.ts";
import type { GameRuntime } from "../../shared/types.ts";
import type { TournamentDedupState } from "../../shared/tournament-dedup-types.ts";
import type {
  DevelopmentPaymentLedgerEntry,
  DevelopmentWalletState,
  DevelopmentWalletIO,
} from "../../cache/match/payment-types.ts";
import type { WalletSession } from "../../game-server/src/wallet/types.ts";

test("control signatures preserve exact freshness boundaries and leave authenticated payload fields uninterpreted", () => {
  const packet = signControl("isolated-secret", { action: "status", userId: "raw" }, 100000);
  for (const at of [70000, 130000])
    assert.deepEqual(verifyControl("isolated-secret", packet, at), {
      action: "status",
      userId: "raw",
    });
  for (const at of [69999, 130001])
    assert.throws(() => verifyControl("isolated-secret", packet, at), { status: 403 });
  assert.throws(() => verifyControl("other-secret", packet, 100000), { status: 403 });
  assert.throws(
    () => verifyControl("isolated-secret", { ...packet, content: packet.content + " " }, 100000),
    { status: 403 },
  );
  const content = JSON.stringify({ at: 100000, nonce: 42, payload: {} });
  const signature = createHmac("sha256", "isolated-secret").update(content).digest("hex");
  assert.throws(() => verifyControl("isolated-secret", { content, signature }, 100000), {
    status: 403,
  });
  assert.equal(
    verifyControl<unknown>("isolated-secret", signControl("isolated-secret", 42, 100000), 100000),
    42,
  );
});

test(
  "real control WebSocket requests retain signed payloads and remote rejection fields without retrying",
  { timeout: 15000 },
  async (t) => {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" }),
      received: unknown[] = [];
    t.after(
      () =>
        new Promise<void>((resolve) => {
          for (const client of server.clients) client.terminate();
          server.close(() => resolve());
        }),
    );
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    server.on("connection", (socket) =>
      socket.on("message", (raw) => {
        const payload = verifyControl<{ action: string; plan: { key: string } }>(
          "isolated-secret",
          JSON.parse(String(raw)),
        );
        received.push(payload);
        if (payload.action === "failure")
          socket.send(
            JSON.stringify({ code: 409, error: "original rejection", reason: "ORIGINAL_REASON" }),
          );
        else if (payload.action === "malformed") socket.send("not-json");
        else
          socket.send(
            JSON.stringify({ code: 200, data: { key: payload.plan.key, amount: "unvalidated" } }),
          );
      }),
    );
    const address = "127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port;
    assert.deepEqual(
      await requestControl(address, "isolated-secret", {
        action: "success",
        plan: { key: "original" },
      }),
      { key: "original", amount: "unvalidated" },
    );
    await assert.rejects(
      requestControl(address, "isolated-secret", { action: "failure", plan: { key: "original" } }),
      { status: 409, reason: "ORIGINAL_REASON" },
    );
    await assert.rejects(
      requestControl(address, "isolated-secret", {
        action: "malformed",
        plan: { key: "original" },
      }),
      SyntaxError,
    );
    assert.equal(received.length, 3);
  },
);

test("development match payment replacement keeps the original in-flight task and journal beyond response expiry", async () => {
  const hot = historyFixture([
    fileURLToPath(new URL("../../cache/match/payments.ts", import.meta.url)),
  ]);
  let at = 0,
    debits = 0,
    credits = 0,
    release!: () => void,
    notify!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      notify = resolve;
    });
  const runtime: GameRuntime & {
    tournamentIdempotency?: TournamentDedupState;
    tournamentPayments?: Map<string, DevelopmentPaymentLedgerEntry>;
  } = {
    clock: () => at,
    config: {},
    rpc: {
      common: {
        async debit() {
          debits++;
          notify();
          await gate;
          return { ok: true };
        },
        async credit() {
          credits++;
          return { ok: true };
        },
      },
    },
  };
  const plan = {
    agentId: 7,
    matchId: 9,
    userId: 42,
    key: "original-charge",
    currency: "CNY",
    gold: 100,
    service: 10,
    total: 110,
  };
  try {
    hot.write(0);
    const old: typeof import("../../cache/match/payments.ts") = await hot.load(0, 0),
      first = old.createDevMatchPayments(runtime);
    const pending = first.charge(plan);
    await started;
    const journal = runtime.tournamentPayments!,
      state = runtime.tournamentIdempotency!,
      tasks = state.pending,
      timer = state.timer;
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    let current = next.createDevMatchPayments(runtime);
    const duplicate = current.charge(plan);
    assert.equal(debits, 1);
    assert.equal(runtime.tournamentPayments, journal);
    assert.equal(state.pending, tasks);
    assert.equal(state.timer, timer);
    release();
    assert.equal((await pending).paidGold, 100);
    assert.equal((await duplicate).paidService, 10);
    assert.equal(journal.size, 1);
    at += TOURNAMENT_DEDUP_TTL_MS;
    current = next.createDevMatchPayments(runtime);
    assert.equal((await current.charge(plan)).paidGold, 100);
    assert.equal(debits, 1);
    assert.equal((await current.refund(plan, false)).refunded, 110);
    assert.equal(credits, 1);
    at += TOURNAMENT_DEDUP_TTL_MS;
    state.sweep!();
    assert.equal((await first.refund(plan, true)).refunded, 110);
    assert.equal(credits, 1);
    assert.equal(journal.size, 1);
  } finally {
    release?.();
    if (runtime.tournamentIdempotency?.timer) clearInterval(runtime.tournamentIdempotency.timer);
    hot.close();
  }
});

test(
  "real development game wallet replacement retains a debited record after save failure and pays refund/prize once",
  { timeout: 15000 },
  async () => {
    const hot = historyFixture([
      fileURLToPath(new URL("../../cache/match/wallet.ts", import.meta.url)),
    ]);
    let balance = 1000,
      debits = 0,
      credits = 0,
      saves = 0,
      release!: () => void,
      notify!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
      }),
      saving = new Promise<void>((resolve) => {
        notify = resolve;
      });
    const matching = { userId: 42, agentId: 7, wallet: 0 },
      foreign = { userId: 42, agentId: 8, wallet: 0 },
      messages: { socket: unknown; id: number; amount: number }[] = [];
    const runtime: GameRuntime & { localMatchWallet?: DevelopmentWalletState } = {
      gateway: {
        async getLoginData() {
          return { agentId: 7 };
        },
      },
      registry: {
        sessions: new Map([
          [matching, matching],
          [foreign, foreign],
        ]),
      } as GameRuntime["registry"],
      wallet: {
        async load(player: WalletSession) {
          player.wallet = balance;
        },
        debit(player: WalletSession, amount: number) {
          debits++;
          balance -= amount;
          player.wallet = balance;
          return { ok: true };
        },
        credit(player: WalletSession, amount: number) {
          credits++;
          balance += amount;
          player.wallet = balance;
          return { ok: true };
        },
        async persist() {
          if (++saves === 1) {
            notify();
            await gate;
            throw Error("isolated save failed");
          }
        },
      },
    };
    const io: DevelopmentWalletIO = {
      send(socket, id, amount) {
        messages.push({ socket, id, amount });
      },
    };
    const plan = {
      agentId: 7,
      matchId: 9,
      userId: 42,
      key: "original-charge",
      currency: "CNY",
      gold: 100,
      service: 10,
      total: 110,
    };
    const body = (operation: string, selected = plan) => ({
      agentId: 7,
      matchId: 9,
      operation,
      plan: selected,
    });
    try {
      hot.write(0);
      const old: typeof import("../../cache/match/wallet.ts") = await hot.load(0, 0),
        first = old.createDevTournamentWallet(runtime, () => io);
      const original = first(body("charge")),
        failed = assert.rejects(original, /isolated save failed/);
      await saving;
      const state = runtime.localMatchWallet!,
        ledger = state.ledger,
        queues = state.queues,
        entry = ledger.get(plan.key)!;
      assert.equal(balance, 890);
      assert.equal(debits, 1);
      hot.write(1);
      const next: typeof old = await hot.load(0, 1),
        current = next.createDevTournamentWallet(runtime, () => io);
      const retry = current(body("charge"));
      assert.equal(runtime.localMatchWallet, state);
      assert.equal(state.ledger, ledger);
      assert.equal(state.queues, queues);
      release();
      await failed;
      assert.equal((await retry).paidGold, 100);
      assert.equal(debits, 1);
      assert.equal(ledger.get(plan.key), entry);
      assert.equal((await current(body("refund"))).refunded, 110);
      assert.equal((await first(body("refund"))).refunded, 110);
      const award = { ...plan, key: "original-award", kind: "money", amount: 50 };
      await Promise.all([
        current(body("award", award)),
        first(body("award", award)),
        current(body("award", award)),
      ]);
      assert.equal(balance, 1050);
      assert.equal(debits, 1);
      assert.equal(credits, 2);
      assert.equal(queues.size, 0);
      assert.deepEqual(
        messages.map((message) => message.amount),
        [1000, 1050],
      );
      assert.ok(messages.every((message) => message.socket === matching && message.id === 9212));
      assert.equal(matching.wallet, 1050);
      assert.equal(foreign.wallet, 0);
      await assert.rejects(current(body("charge", { ...plan, total: 111 })), { status: 409 });
      assert.equal(debits, 1);
    } finally {
      release?.();
      hot.close();
    }
  },
);
