import assert from "node:assert/strict";
import test from "node:test";
import { roomFee } from "../../../game-server/src/core/seat/room-fee";
import { holdemSettlement } from "../../../game-server/src/games/holdem/settlement";
import { splitFee } from "../../../game-server/src/games/blackjack/casino";
import { roomRules as mahjong } from "../../../game-server/src/games/mahjong/config";
import { roomRules as sgay } from "../../../game-server/src/games/sgay/config";

test("fees use integer positive profit only and ignore legacy room rates and caps", () => {
  assert.deepEqual([-1000, 0, 1, 19, 20, 30, 50, 639, 2000].map(roomFee),
    [0, 0, 0, 0, 1, 1, 2, 31, 100]);
  assert.throws(() => roomFee(0.1), RangeError);
  assert.equal(sgay({ tax_percent: 0, max_tax: 1 }).taxPercent, 500);
  assert.equal(sgay({ taxPercent: 999, maxTax: 1 }).maxTax, 0);
  assert.equal(mahjong({ room_type: 28, tax_percent: 0 }).taxPercent, 500);
});

test("holdem charges pot profit once and keeps insurance independent of fees", () => {
  const table = { roomType: 19 };
  const player = { uid: 7, totalBet: 100, folded: false };
  const insurance = {
    purchases: new Map([[7, { amount: 20, odds: 6, hit: false, profit: 0 }]]),
    offers: new Map([[7, { outs: [12], odds: 6, fullPool: 200, baoBen: 20 }]]),
    resolved: new Set<number>(),
    announced: true,
  };
  const miss = holdemSettlement(table, player, 200, insurance, 11);
  assert.deepEqual(miss, { tax: 5, profit: -20, bet: 20, hit: false, score: 75, payout: 195 });
  const hit = holdemSettlement(table, player, 0, insurance, 12);
  assert.deepEqual(hit, { tax: 0, profit: 120, bet: 20, hit: true, score: 20, payout: 140 });
  assert.equal(holdemSettlement(table, player, 100, undefined, 12).tax, 0);
  assert.equal(holdemSettlement({ roomType: 101 }, player, 200, undefined, 12).score, 100);
  assert.equal(holdemSettlement({ ...table, mtt: true }, player, 200, undefined, 12).tax, 0);
});

test("blackjack aggregates split and side results per account before rounding", () => {
  assert.deepEqual(splitFee(19, 1), { tax: 1, mainTax: 0, sideTax: 1 });
  assert.deepEqual(splitFee(100, -100), { tax: 0, mainTax: 0, sideTax: 0 });
  assert.deepEqual(splitFee(-200, 100), { tax: 0, mainTax: 0, sideTax: 0 });
  assert.deepEqual(splitFee(100, 1), { tax: 5, mainTax: 4, sideTax: 1 });
  assert.deepEqual(splitFee(-100, 200), { tax: 5, mainTax: 0, sideTax: 5 });
});
