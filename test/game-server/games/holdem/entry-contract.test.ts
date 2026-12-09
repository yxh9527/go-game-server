import assert from "node:assert/strict";
import test from "node:test";
import { HoldemGame } from "../../../../game-server/src/games/holdem/HoldemGame";
import { createTexasTable } from "../../../../game-server/src/games/holdem/engine";
import type {
  HoldemGameContext,
  HoldemEntryTable,
  HoldemTableContext,
} from "../../../../game-server/src/games/holdem/types";
import { fixtureGameContext } from "../../../fixtures/game-context";
import { SEND, PUSH } from "../../../../game-server/src/messages";

test("production replay entry reads all room hands without querying player-scoped records", async () => {
  const game = new HoldemGame(),
    table = createTexasTable(700000, 19, {}),
    queries: Record<string, unknown>[] = [],
    sent: { id: number; payload: unknown }[] = [];
  const ctx = fixtureGameContext<HoldemGameContext>({
    table,
    session: { userId: 42, agentId: 7, currency: "CNY" },
    io: {},
    runtime: {
      env: "prod",
      gateway: {
        async getUserCenter(query: Record<string, unknown>) {
          queries.push(query);
          return { records: [] };
        },
      },
    },
    send(id: number, payload: unknown) {
      sent.push({ id, payload });
    },
  });
  table.history.push({
    innerEndTime: Date.now(),
    gameRoomId: table.roomId,
    currentInningNum: 2,
    firstGameList: [],
    secondGameList: [],
  });
  const members = table.members;
  const handled = await game.onMessage(ctx, SEND.DZPK_SEND_GAME_BACK_REQ, {
    roomId: 999999,
    beginNum: 0,
    endNum: 1,
  });
  assert.equal(handled, true);
  assert.deepEqual(queries, []);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, PUSH.DZPK_PUSH_GAME_BACK_MSG);
  assert.equal((sent[0].payload as { totalNum: number }).totalNum, 2);
  assert.equal(
    (sent[0].payload as { playBackList: { currentInningNum: number }[] }).playBackList[0]
      .currentInningNum,
    2,
  );
  assert.equal(table.members, members);
  assert.equal(table.hand, null);
});

test("tournament entry waits for the original rest clock and cash AOF admission reads remaining table chips", () => {
  const game = new HoldemGame();
  const { mtt, ...room } = createTexasTable(700000, 19, {});
  const table: HoldemEntryTable = room;
  const clock = { waitingIndex: 1, restUntil: Date.now() + 60000 };
  table.roomType = 101;
  table.mtt = {
    id: 9,
    clock,
    config: { startedAt: Date.now(), levels: [{ min: 10, max: 20, bet: 0, interval: 60 }] },
  };
  const sent: number[] = [];
  const ctx = fixtureGameContext<HoldemTableContext>({
    table,
    io: {
      broadcast(id: number) {
        sent.push(id);
      },
    },
  });
  const inning = table.currentInning;
  game.startRound(ctx);
  assert.equal(table.currentInning, inning);
  assert.equal(table.hand, null);
  assert.equal(table.mtt.clock, clock);
  assert.deepEqual(sent, []);
  table.mtt = undefined;
  table.roomType = 19;
  table.playMode = 9;
  table.aofBet = 100;
  table.carryMin = 100;
  const below = { uid: 42, pos: 0, point: 99 },
    eligible = { uid: 43, pos: 1, point: 100 };
  table.members = [below, eligible];
  assert.deepEqual(game.seated(table), [eligible]);
  assert.equal(game.defaultBuyIn(table), 100);
  assert.equal(game.shouldStandAfterRound(table, below), true);
  assert.equal(game.shouldStandAfterRound(table, eligible), false);
});
