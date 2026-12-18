import test from "node:test";
import assert from "node:assert/strict";
import config from "../../../game-server/src/games/baccarat/config";
import { configuredOdds } from "../../../game-server/src/games/baccarat/odds";
import type { BaccaratPrepared, BaccaratTable } from "../../../game-server/src/games/baccarat/types";
import { applyCycle, makeShoe, prepareHand } from "../../../game-server/src/games/baccarat/engine";
import {
  hasHumanBets,
  humanLiability,
} from "../../../game-server/src/core/control/hundred/index";
import {
  decisionFromLoseCandidate,
  ensureReservedOrForceLose,
} from "../../../game-server/src/core/control/hundred/prepay-force-lose";
import { PUSH } from "../../../game-server/src/messages";

function areaOdds() {
  return configuredOdds(config);
}

function baseTable(overrides: Partial<BaccaratTable> = {}): BaccaratTable {
  const deck = makeShoe(1);
  const table = {
    roomId: 58001,
    roomType: 58,
    roomIndex: 1,
    gameId: "baccarat",
    kind: "hundred" as const,
    agentId: 7,
    inning: 3,
    state: 3,
    playMode: 0,
    people: 1,
    tick: 0,
    deck,
    deckPos: 0,
    cutIndex: 40,
    totalCardsNum: deck.length,
    remainCardsNum: deck.length,
    collectCardCount: 0,
    dealCardCount: 0,
    dealRealCount: 0,
    supplyState: 0,
    totalBetsByArea: [],
    playerBets: new Map(),
    playerSessions: new Map(),
    ways: { 1: [], 9: [] },
    lastResult: null,
    preparedHand: null,
    config,
    cfg: {
      game_number: 91001,
      finance_level: 1,
      play_mode: 0,
      room_index: 1,
      game_room_config_id: 5803,
    },
    ...overrides,
  };
  return table as BaccaratTable;
}

function preparedFrom(
  table: BaccaratTable,
  player: number[],
  banker: number[],
): BaccaratPrepared {
  const start = table.deckPos;
  const cards = [...player, ...banker];
  for (let i = 0; i < cards.length; i += 1) table.deck[start + i] = cards[i];
  return {
    player: player.slice(),
    banker: banker.slice(),
    start,
    next: start + cards.length,
    areaOdds: areaOdds(),
  };
}

test("ensureReservedOrForceLose: PrePay once; on fail forceLose without retry", async () => {
  let reserves = 0;
  let forced = 0;
  const errors: unknown[] = [];
  await ensureReservedOrForceLose({
    tryReserve: async () => {
      reserves += 1;
      throw new Error("NO_ENOUGH_POOL");
    },
    forceLose: () => {
      forced += 1;
    },
    log: {
      error(...args: unknown[]) {
        errors.push(args[0]);
      },
    },
    context: "prepay-once-failed",
  });
  assert.equal(reserves, 1);
  assert.equal(forced, 1);
  assert.equal(errors.length, 1);
  assert.equal(errors[0], "prepay-once-failed");
});

test("ensureReservedOrForceLose: success does not forceLose", async () => {
  let forced = 0;
  await ensureReservedOrForceLose({
    tryReserve: async () => {},
    forceLose: () => {
      forced += 1;
    },
  });
  assert.equal(forced, 0);
});

test("decisionFromLoseCandidate tags PREPAY_FAILED_FORCE_LOSE", () => {
  const decision = decisionFromLoseCandidate({
    id: "lose",
    mode: "PLAYER_LOSE",
    betAmount: "1.00",
    payout: "0.00",
  });
  assert.equal(decision.selectedCandidateId, "lose");
  assert.equal(decision.mode, "PLAYER_LOSE");
  assert.equal(decision.reason, "PREPAY_FAILED_FORCE_LOSE");
  assert.equal(decision.decisionId, "prepay-force-lose");
});

test("PrePay fails once → force lose and broadcast without second PrePay", async () => {
  const table = baseTable();
  // Player-heavy natural so force-lose sampling usually reduces payout.
  const natural = preparedFrom(table, [0, 8], [1, 2]);
  table.preparedHand = natural;
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY", agentId: 7 });
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);
  const naturalPayout = humanLiability(
    table,
    natural.player,
    natural.banker,
    natural.areaOdds,
  ).payoutScore;

  let reserves = 0;
  const errors: unknown[] = [];
  const order: string[] = [];
  const io = {
    log: {
      error(...args: unknown[]) {
        errors.push(args[0]);
      },
    },
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-round", gameId: 91001, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision(request: {
            candidates: { id: string; mode: string; payout: string }[];
          }) {
            order.push("finance");
            const naturalCand = request.candidates.find((c) => c.id === "natural")!;
            return {
              code: 0,
              mode: naturalCand.mode,
              selectedCandidateId: naturalCand.id,
              maxPayout: naturalCand.payout,
              decisionId: "decision-natural",
              reason: "PREFERRED_AFFORDABLE",
            };
          },
        };
      },
      async awaitReserveLottery() {
        order.push("reserve");
        reserves += 1;
        throw Object.assign(new Error("pool short"), { code: "NO_ENOUGH_POOL" });
      },
      reserveLottery() {
        order.push("queued-reserve");
      },
    },
    broadcast(id: number) {
      if (id === PUSH.SHOWDOWN_POKERS) order.push("broadcast");
    },
    sendUser() {},
    send() {},
    forEachPlayer(fn: (session: { userId: number; bot?: boolean }) => void) {
      fn({ userId: 71, bot: false });
    },
    writeFairProof() {},
  };

  await applyCycle(io as never, table, 4);
  assert.deepEqual(order, ["finance", "reserve", "broadcast"]);
  assert.equal(reserves, 1);
  assert.ok(table.lastResult);
  const finalPayout = humanLiability(
    table,
    table.lastResult.player,
    table.lastResult.banker,
    table.lastResult.areaOdds!,
  ).payoutScore;
  assert.ok(finalPayout <= naturalPayout);
  assert.ok(
    errors.some(
      (e) => typeof e === "string" && e.includes("forcing PLAYER_LOSE without retry"),
    ),
  );
});

test("no human bets: sync reveal, no awaitReserveLottery retry", async () => {
  const table = baseTable();
  table.playerSessions!.set(72, { userId: 72, bot: true, currency: "CNY" });
  table.playerBets.set(72, [{ areaId: 1, total: 5000 }]);
  assert.equal(hasHumanBets(table), false);

  let awaitReserves = 0;
  const io = {
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-test", gameId: 91001, agent: 7, level: 1, symbol: "x" };
          },
          getPoolControlDecision() {
            return { code: 0 };
          },
        };
      },
      async awaitReserveLottery() {
        awaitReserves += 1;
      },
      reserveLottery() {},
    },
    broadcast() {},
    sendUser() {},
    send() {},
    forEachPlayer(fn: (session: { userId: number; bot?: boolean }) => void) {
      fn({ userId: 72, bot: true });
    },
    writeFairProof() {},
  };
  prepareHand(io as never, table);
  const natural = table.preparedHand!;
  const result = applyCycle(io as never, table, 4);
  assert.equal(result, undefined);
  assert.ok(table.lastResult);
  assert.deepEqual(table.lastResult.player, natural.player);
  assert.deepEqual(table.lastResult.banker, natural.banker);
  assert.equal(awaitReserves, 0);
});
