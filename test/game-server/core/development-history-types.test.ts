import assert from "node:assert/strict";
import test from "node:test";
import { legacyUserCenterRecords } from "../../../cache/game-server/user-center.ts";
import { localPlayerPanelRecords } from "../../../cache/game-server/player-panel.ts";
import { playerPanelStatistics, publicPlayerHand } from "../../../shared/player-panel.ts";
import type {
  DevelopmentHistoryRuntime,
  DevelopmentHistoryTable,
} from "../../../cache/game-server/history-types.ts";
import type { UserCenterReport } from "../../../game-server/src/core/user-center-report-types.ts";
import type { PanelHandRecord } from "../../../shared/player-panel-types.ts";

function fixture() {
  const saved: UserCenterReport = {
    id: "saved",
    userId: 42,
    agentId: 7,
    currency: "CNY",
    gameId: "holdem",
    roomType: 19,
    roomId: 700000,
    inning: 1,
    endedAt: 2000,
    net: -10,
    effectiveBet: 20,
    balance: 990,
    detail: { firstGameList: [] },
  };
  const table: DevelopmentHistoryTable = {
    agentId: 7,
    gameId: "holdem",
    roomId: 700000,
    roomType: 19,
    history: [
      {
        currentInningNum: 1,
        firstGameList: [
          {
            uid: 42,
            score: -10,
            cards: [0, 12, 5, 6, 7],
            handPais: [0, 12],
            commonPoker: [5, 6, 7],
            operateList: [{ gameState: 4, operate: 7, cards: [0, 12] }],
          },
          {
            uid: 43,
            score: 10,
            cards: [30, 31, 5, 6, 7],
            showCards: [-1, 31],
            commonPoker: [5, 6, 7],
            operateList: [{ gameState: 4, operate: 7, cards: [30, 31] }],
          },
        ],
      },
      {
        currentInningNum: 2,
        firstGameList: [{ uid: 42, score: 5, cards: [1, 2], operateList: [] }],
      },
    ],
  };
  const records = new Map([
    ["saved", saved],
    ["foreign", { ...saved, id: "foreign", agentId: 8, net: 999 }],
  ]);
  const runtime: DevelopmentHistoryRuntime = {
    userCenterState: { records },
    registry: {
      tables: new Map([
        ["one", table],
        ["foreign", { ...table, agentId: 8 }],
        ["match", { ...table, mtt: {} }],
      ]),
      listAgentGameRooms(agentId, gameId) {
        return agentId === 7 && gameId === "holdem" ? [table] : [];
      },
    },
  };
  return { runtime, table, saved, records };
}

test("legacy user-center uses only original settlement dates and masks opponent holes without synthesizing balances", () => {
  const { runtime, table, saved, records } = fixture(),
    original = structuredClone(table);
  const output = legacyUserCenterRecords(runtime, { userId: 42, agentId: 7 });
  assert.equal(output.length, 1);
  assert.equal(output[0].endedAt, 2000);
  assert.equal(output[0].currency, undefined);
  assert.equal(output[0].balance, undefined);
  assert.deepEqual(output[0].detail!.ownCards, [0, 12]);
  assert.deepEqual(output[0].detail!.winCards, [-1, 31]);
  const players = output[0].detail!.firstGameList as {
    uid: number;
    handPais: number[];
    operateList: { cards?: number[]; gameState?: number }[];
  }[];
  assert.deepEqual(players.find((p) => p.uid === 43)!.handPais, [-1, 31]);
  assert.equal(players[1].operateList[0].cards, undefined);
  assert.deepEqual(table, original);
  assert.equal(records.get("saved"), saved);
  assert.equal(saved.balance, 990);
});

test("local panel keeps undated old hands without adding them to recent totals or leaking opponent private holes", () => {
  const { runtime, table, saved } = fixture(),
    original = structuredClone(table);
  const rows = localPlayerPanelRecords(runtime, { agentId: 7, targetId: 42, currency: "CNY" });
  assert.equal(rows.length, 2);
  const first = rows.find((row) => row.inning === 1)!,
    undated = rows.find((row) => row.inning === 2)!;
  assert.equal(first.endedAt, 2000);
  assert.equal(first.effectiveBet, 20);
  assert.equal(undated.endedAt, undefined);
  const stats = playerPanelStatistics(rows, { targetId: 42, roomId: 700000, now: 3000 });
  assert.equal(stats.totalHands, 2);
  assert.equal(stats.oneWeekHands, 1);
  assert.equal(stats.oneWeekScore, -10);
  // The reader retains the server's scoped old row. The shared display layer
  // enforces which viewer can see its own private holes.
  const view = publicPlayerHand(first as PanelHandRecord, 42);
  assert.deepEqual(view.firstGameList.find((p) => p.uid === 42)!.handPais, [0, 12]);
  assert.deepEqual(view.firstGameList.find((p) => p.uid === 43)!.handPais, [-1, 31]);
  assert.deepEqual(table, original);
  assert.equal(saved.endedAt, 2000);
});
