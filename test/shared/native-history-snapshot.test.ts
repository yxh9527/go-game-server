import type { RoomState } from "../../shared/types";
import test from "node:test";
import assert from "node:assert/strict";
import { nativeHistorySnapshot } from "../../shared/native-history-snapshot";
import { nativeHistoryDetail } from "../../shared/game-history-detail";
import { nativeHistory as niuniu } from "../../game-server/src/games/niuniu/history";
import { nativeHistory as zjh } from "../../game-server/src/games/zjh/history";
import { nativeHistory as mahjong } from "../../game-server/src/games/mahjong/history";
import { nativeHistory as sss } from "../../game-server/src/games/sss/history";
import { nativeHistory as blackjack } from "../../game-server/src/games/blackjack/history";
import { nativeHistory as sgay } from "../../game-server/src/games/sgay/history";

function legacy(type = 24) {
  return {
    id: "original",
    userId: 42,
    agentId: 7,
    currency: "CNY",
    roomId: 700001,
    roomType: type,
    inning: 3,
    endedAt: 123456789,
    playMode: 0,
    room: { ante: 100, seeCardNo: 3 },
    detail: {
      firstGameList: [
        {
          uid: 42,
          pos: 0,
          userName: "original-own",
          handPais: [1, 2, 3, 4, 5],
          showCards: [1, 2, 3, 4, 5],
          score: 100,
          banker: true,
        },
        {
          uid: 43,
          pos: 1,
          userName: "original-peer",
          handPais: [6, 7, 8, 9, 10],
          showCards: [6, 7, 8, 9, 10],
          score: -100,
        },
      ],
      reportMsg: { reportFree: 0, playerList: [] },
    },
  };
}

test("legacy final rows show original cards, names, scoring and look-card rule without inventing action history", () => {
  const record = legacy(),
    original = structuredClone(record),
    snapshot = nativeHistorySnapshot(record);
  assert.equal(snapshot.finalOnly, true);
  assert.equal(snapshot.row.currentInningNum, 3);
  assert.equal(snapshot.row.endTime, record.endedAt);
  assert.equal(snapshot.row.seeCardNo, 3);
  assert.equal(snapshot.row.firstGameList[0].posType, 1);
  assert.deepEqual(snapshot.row.firstGameList[1].cardTypePokers, [6, 7, 8, 9, 10]);
  assert.equal(
    nativeHistoryDetail(record),
    null,
    "missing action process cannot become a full HTTP replay",
  );
  snapshot.row.firstGameList[0].handPais.length = 0;
  assert.deepEqual(record, original);
});

test("legacy Jinhua conceals private opponent cards in all nested aliases and keeps only explicitly shown cards", () => {
  const record = legacy(25),
    peer: any = record.detail.firstGameList[1];
  peer.showCards = [-1, -1, 8];
  peer.cardTypeId = 7;
  peer.cardTypeInfo = { handCardList: [6, 7, 8] };
  peer.commonPoker = [6, 7, 8];
  peer.frontCards = [6, 7, 8];
  peer.operateList = [
    { gameState: 3, cards: [6, 7, 8] },
    { gameState: 5, nested: { handCards: [6, 7, 8] } },
  ];
  const before = structuredClone(record),
    snapshot = nativeHistorySnapshot(record),
    visible = snapshot.row.firstGameList[1];
  for (const field of ["handPais", "commonPoker", "frontCards"])
    assert.deepEqual(visible[field], [-1, -1, 8]);
  assert.equal(visible.cardTypeInfo, undefined);
  assert.deepEqual(visible.operateList[0].cards, [-1, -1, 8]);
  assert.equal(visible.cardTypeId, 0);
  const nested = visible.operateList[1].nested as { handCards: unknown };
  assert.deepEqual(nested.handCards, [-1, -1, 8]);
  assert.deepEqual(record, before);
  assert.deepEqual(snapshot.row.firstGameList[0].handPais, [1, 2, 3, 4, 5]);
});

test("missing comparison or dealer original data stays unavailable instead of using the current room state", () => {
  const sss = legacy(27);
  assert.equal(nativeHistorySnapshot(sss), null);
  (sss.detail as any).compareResult = { scoreMap: { 42: 100, 43: -100 }, compareResults: [] };
  assert.deepEqual(nativeHistorySnapshot(sss).row.compareResult, (sss.detail as any).compareResult);
  const blackjack = legacy(31);
  assert.equal(nativeHistorySnapshot(blackjack), null);
  (blackjack.detail as any).dealerResults = [{ handCards: [3, 4], xiaZhuData: 0 }];
  const snapshot = nativeHistorySnapshot(blackjack);
  assert.equal(snapshot.row.firstGameList[0].banker, true);
  assert.deepEqual(
    snapshot.row.firstGameList[0].handResults,
    (blackjack.detail as any).dealerResults,
  );
  const unrelated = legacy();
  unrelated.userId = 99;
  assert.equal(nativeHistorySnapshot(unrelated), null);
  const older = legacy();
  delete older.room.seeCardNo;
  (older.detail.firstGameList[0] as any).seeCardNo = 2;
  assert.equal(nativeHistorySnapshot(older).row.seeCardNo, 2, "saved per-player rule was ignored");
});

test("older string player-list format is accepted; init and unparseable details never substitute for log detail", () => {
  const record = legacy(32);
  (record.detail as any).firstGameList = JSON.stringify(record.detail.firstGameList);
  assert.equal(nativeHistorySnapshot(record).row.firstGameList.length, 2);
  const throughEnd = legacy(32);
  (throughEnd.detail as any).gameEndData = JSON.stringify({
    playerList: throughEnd.detail.firstGameList,
  });
  delete throughEnd.detail.firstGameList;
  assert.equal(nativeHistorySnapshot(throughEnd).row.firstGameList[0].userName, "original-own");
  assert.equal(
    nativeHistorySnapshot({ ...record, detail: null, init: JSON.stringify(record.detail) }),
    null,
  );
  assert.equal(nativeHistorySnapshot({ ...record, detail: "invalid" }), null);
});

test("all legacy native result formats can be queried after the hand and local history are removed", async () => {
  for (const [type, history] of [
    [24, niuniu],
    [25, zjh],
    [26, mahjong],
    [27, sss],
    [28, mahjong],
    [30, mahjong],
    [31, blackjack],
    [32, sgay],
  ] as const) {
    const record = legacy(type);
    if (type === 27)
      (record.detail as any).compareResult = {
        scoreMap: { 42: 100, 43: -100 },
        compareResults: [],
      };
    if (type === 31) (record.detail as any).dealerResults = [{ handCards: [3, 4], xiaZhuData: 0 }];
    if ([26, 28, 30].includes(type)) {
      (record.detail as any).resultList = structuredClone(record.detail.firstGameList);
      (record.detail as any).bankerPos = 0;
    }
    const original = structuredClone(record);
    const table: RoomState = {
      roomId: record.roomId,
      roomType: type,
      agentId: 7,
      gameId: "legacy",
      playMode: 1,
      ante: 999,
      roomRules: { seeCardNo: 4 },
      hand: null,
      history: [],
    };
    const result = await history.query(
      {
        table,
        session: { userId: 42, agentId: 7, currency: "CNY" },
        runtime: { gateway: { getUserCenter: async () => ({ records: [record] }) } },
      },
      {},
    );
    const row = (() => {
      if (type === 24 || type === 27) {
        assert.ok("dataInfo" in result && result.dataInfo);
        return result.dataInfo;
      }
      if (type === 31) {
        assert.ok("gameBackInfo" in result);
        return { firstGameList: result.gameBackInfo.inningInfo[0] };
      }
      assert.ok("playBackList" in result);
      return result.playBackList[0];
    })();
    assert.ok(row.firstGameList.length >= 2, "native final result was empty for type " + type);
    assert.equal(row.firstGameList.find((player) => player.uid === 42).userName, "original-own");
    if (type === 24) {
      assert.ok("seeCardNo" in result);
      assert.equal(result.seeCardNo, 3);
      assert.equal(row.firstGameList[0].seeCardNo, 3);
    }
    if (type === 31) {
      assert.ok("gameBackInfo" in result);
      assert.equal(result.gameBackInfo.ante, 100, "old record used the current room stake");
      assert.equal(result.gameBackInfo.playMode, 0, "old record used current casino mode");
    } else {
      assert.ok("ante" in result);
      assert.equal(result.ante, 100, "old record used the current room stake");
    }
    assert.deepEqual(record, original);
  }
});

test("new native snapshots preserve full replay detail without being downgraded to final-only", () => {
  const record = legacy(32);
  (record.detail as any).nativeHistory = {
    row: { firstGameList: record.detail.firstGameList, currentInningNum: 3 },
    config: { roomType: "sgya" },
    events: [{ uid: 42, operationType: 1, bet: 100 }],
  };
  const snapshot = nativeHistorySnapshot(record);
  assert.equal(snapshot.finalOnly, undefined);
  const detail = nativeHistoryDetail(record);
  assert.equal(JSON.parse(detail.exploitsInfoMsgs[0].roundList)[0].bet, 100);
});

test("native replay detail supplies normalized avatars and the saved pot", () => {
  const record = legacy(32);
  (record.detail as any).nativeHistory = {
    row: {
      firstGameList: [
        { uid: 42, userInfo: { name: "original", icon: 90024 }, score: 10 },
        { uid: 43, userInfo: { name: "peer", icon: "90007" }, score: -10 },
      ],
      currentInningNum: 3,
      pot: 200,
    },
    config: { roomType: "sgya" },
    events: [{ uid: 42, operationType: 1, bet: 100 }],
  };
  const detail = nativeHistoryDetail(record),
    message = detail.exploitsInfoMsgs[0],
    rows = JSON.parse(message.inningResults),
    info = JSON.parse(message.inningInfo);
  assert.equal(message.pot, 200);
  assert.equal(info.pot, 200);
  assert.equal(rows[0].userInfo.icon, "/avator/90024.png");
  assert.equal(rows[1].userInfo.icon, "/avator/90007.png");
});
