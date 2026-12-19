import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { planBets } from "./player-runner/market";
import { createReport } from "./player-runner/report";
import { remaining, reserve, type RoomRun } from "./player-runner/context";
import { seededRandom } from "./player-runner/wire";

test("street arcade rotates through all 30 points while always mixing both groups", () => {
  for (const roomType of [53, 54, 55, 56, 57]) {
    const rng = seededRandom(75);
    const all = Array.from({ length: 30 }, (_, i) => ({
      areaId: i + 1,
      minimum: i % 4 === 0 ? 1000 : 100,
      covered: 0,
    }));
    for (let turn = 0; turn < 20; turn++) {
      const { bets } = planBets(all, 3000, 1000, roomType, rng);
      assert.ok(bets.some((bet) => bet.areaId <= 15));
      assert.ok(bets.some((bet) => bet.areaId > 15));
      assert.ok(bets.reduce((sum, bet) => sum + bet.total, 0) <= 3000);
      for (const bet of bets) {
        const point = all[bet.areaId - 1];
        assert.ok(bet.total >= point.minimum && bet.total <= 1000);
        point.covered++;
      }
    }
    assert.equal(all.filter((point) => point.covered).length, 30);
  }
});

test("hundred blackjack avoids incompatible bets and hundred niuniu uses reserved exposure", () => {
  const rng = seededRandom(1024);
  const points = Array.from({ length: 6 }, (_, i) => ({ areaId: i + 1, minimum: 100, covered: 0 }));
  for (let turn = 0; turn < 20; turn++) {
    const { bets } = planBets(points, 1000, 200, 60, rng);
    assert.ok(bets.every((bet) => !bets.some((other) => other.areaId === bet.areaId + 3)));
  }
  assert.deepEqual(planBets(points, 999, 200, 52, rng).bets, []);
  assert.equal(planBets(points, 1000, 200, 52, rng).bets.length, 1);
});

test("settlements are deduplicated and unknown stake does not feed payout totals", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gogame-player-runner-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const report = createReport(dir, 3);
  const group = {
    account: "sim",
    currency: "CNY",
    game: "mahjong",
    roomId: 1,
    config: 2,
    playMode: 0,
  };
  assert.equal(report.settle(group, 5, { net: 100, actions: 0 }), true);
  assert.equal(report.settle(group, 5, { net: 100 }), false);
  report.area(group, 1, "offered");
  report.area(group, 1, "accepted");
  report.area(group, 2, "closed");
  assert.equal(report.covered("sim", "mahjong"), false);
  report.area(group, 1, "settled");
  assert.equal(report.covered("sim", "mahjong"), true);
  report.protect("private-credential");
  report.error(group, new Error("private-credential at https://example.invalid/private?token=x"));
  report.summary();
  report.summary(true);
  const [first, last] = readFileSync(report.summaries, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(last.players[0].net, 100);
  assert.equal(last.players[0].payout, 0);
  assert.equal(last.players[0].missingStake, 1);
  assert.equal(last.players[0].automaticHands, 1);
  assert.deepEqual(last.coverage[0].neverOpened, [2]);
  assert.equal(first.window[0].net, 100);
  assert.equal(last.window[0].net, 0);
  assert.doesNotMatch(readFileSync(report.events, "utf8"), /private-credential|example\.invalid/);
});

test("uncertain operations keep reserved exposure and successful settlements restore only available budget", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gogame-player-budget-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const report = createReport(dir, 3);
  const group = {
    account: "sim",
    currency: "CNY",
    game: "arcade-bcbm",
    roomId: 1,
    config: 2,
    playMode: 0,
  };
  const run = {
    report,
    group,
    limits: { maxSingle: 500, maxTotal: 1000, maxLoss: 500 },
  } as RoomRun;
  const settleFirst = reserve(run, 250);
  assert.equal(remaining(run), 250);
  assert.throws(() => reserve(run, 300), /上限/);
  report.settle(group, 1, { net: -100, stake: 250 });
  settleFirst(250);
  assert.equal(remaining(run), 400);
  reserve(run, 400);
  assert.equal(remaining(run), 0);
  assert.equal(report.forGroup(group).exposure, 400);
});
