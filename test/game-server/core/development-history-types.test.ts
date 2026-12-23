import assert from "node:assert/strict";
import test from "node:test";
import { localPlayerPanelRecords } from "../../../cache/game-server/player-panel";
import { playerPanelStatistics, publicPlayerHand } from "../../../shared/player-panel";
import type {
  DevelopmentHistoryRuntime,
  DevelopmentHistoryTable,
} from "../../../cache/game-server/history-types";
import type { UserCenterReport } from "../../../game-server/src/core/history/user-center-report-types";
import type { PanelHandRecord } from "../../../shared/types";

function fixture() {
  const saved: UserCenterReport = {
    id: "saved",
    roomInstanceId: "42e215ef-0b78-4a36-9cdf-0f23b1427c86",
    inningId: "42e215ef-0b78-4a36-9cdf-0f23b1427c86:1",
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
  const view = publicPlayerHand({ ...(first as PanelHandRecord), roomType: 19 }, 42, 2, 5);
  assert.deepEqual(view.firstGameList.find((p) => p.uid === 42)!.handPais, [0, 12]);
  assert.deepEqual(view.firstGameList.find((p) => p.uid === 43)!.handPais, [-1, 31]);
  assert.deepEqual(table, original);
  assert.equal(saved.endedAt, 2000);
});
