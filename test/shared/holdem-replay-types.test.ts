import assert from "node:assert/strict";
import test from "node:test";
import {
  formatHoldemReplayList,
  formatHoldemReplayDetail,
} from "../../shared/holdem-replay-format";
import type { ReplayFormatTable } from "../../shared/types";

test("partial disclosure preserves only shown holes in list output and never changes the original settled record", () => {
  const table: ReplayFormatTable = {
    roomId: 700000,
    roomType: 19,
    history: [
      {
        gameRoomId: 700000,
        currentInningNum: 1,
        pot: 40,
        firstGameList: [
          {
            uid: 43,
            pos: 1,
            score: -20,
            insuranceBet: 25,
            insuranceProfit: -25,
            folded: true,
            openingPoint: 1000,
            showCards: [-1, 4],
            cards: [3, 4, 5, 6, 7, 8, 9],
            commonPoker: [5, 6, 7, 8, 9],
            handPais: [3, 4, 5, 6, 7],
            cardTypeInfo: { cardTypeId: 8, handCardList: [3, 4, 5, 6, 7] },
            operateList: [
              { gameState: 3, cards: [3, 4] },
              { gameState: 4, operate: 6, bet: 0 },
            ],
          },
        ],
      },
    ],
  };
  const original = structuredClone(table);
  const list = formatHoldemReplayList(table, { roomId: 700000 }),
    player = list.playBackList[0].firstGameList[0];
  assert.deepEqual(player.showCards, [-1, 4]);
  assert.deepEqual(player.cards, [-1, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(player.handPais, []);
  assert.deepEqual(player.cardTypePokers, []);
  assert.equal(player.cardTypeId, -1);
  assert.deepEqual(player.operateList.find((action) => action.gameState === 3)!.cards, [-1, 4]);
  const detail = formatHoldemReplayDetail(table, 1)!.exploitsInfoMsgs[0];
  const rows: {
    uid: number;
    handPais: number[];
    cardTypeInfo?: unknown;
    insuranceBet: number;
    insuranceProfit: number;
    winInsurance: number;
    totalInsuranceAmount: number;
    winInsuranceScore: number;
  }[] = JSON.parse(detail.inningResults);
  assert.deepEqual(rows[0].handPais, []);
  assert.equal(rows[0].cardTypeInfo, undefined);
  assert.equal(rows[0].insuranceBet, 25);
  assert.equal(rows[0].insuranceProfit, -25);
  assert.equal(rows[0].winInsurance, -25);
  assert.equal(rows[0].totalInsuranceAmount, 25);
  assert.equal(rows[0].winInsuranceScore, -25);
  assert.equal(detail.totalInsurance, 25);
  assert.equal(list.playBackList[0].insurance, detail.totalInsurance);
  assert.deepEqual(detail.memberResults[0].pais, []);
  assert.deepEqual(table, original);
});

test("legacy timeline reconstruction inserts only dealt board streets and stays repeatable without adding source order fields", () => {
  const table: ReplayFormatTable = {
    roomId: 700000,
    roomType: 19,
    smallBlind: 5,
    bigBlind: 10,
    history: [
      {
        currentInningNum: 1,
        pot: 40,
        firstGameList: [
          {
            uid: 42,
            showCards: true,
            cards: [1, 2, 5, 6, 7, 8],
            commonPoker: [5, 6, 7, 8],
            operateList: [
              { gameState: 4, operate: 7, pot: 10, bet: 10 },
              { gameState: 6, operate: 7, pot: 40, currentBetScore: 20 },
            ],
          },
          {
            uid: 43,
            showCards: [-1, -1],
            operateList: [{ gameState: 4, operate: 7, pot: 20, bet: 10 }],
          },
        ],
      },
    ],
  };
  const original = structuredClone(table),
    first = formatHoldemReplayDetail(table, 1)!;
  assert.deepEqual(formatHoldemReplayDetail(table, 1), first);
  const rounds: {
    gameState: number;
    operationType: number;
    pot: number;
    flopPokerList: number[];
    turnPoker: number;
  }[] = JSON.parse(first.exploitsInfoMsgs[0].roundList);
  assert.deepEqual(
    rounds.map((round) => round.gameState),
    [4, 4, 5, 6, 7, 11],
  );
  assert.equal(rounds.find((round) => round.gameState === 5)!.pot, 20);
  assert.deepEqual(rounds.find((round) => round.gameState === 5)!.flopPokerList, [5, 6, 7]);
  assert.equal(rounds.find((round) => round.gameState === 7)!.turnPoker, 8);
  assert.equal(rounds.filter((round) => round.operationType === 11).length, 1);
  assert.deepEqual(table, original);
});
