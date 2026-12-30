import assert from "node:assert/strict";
import { createDecipheriv } from "node:crypto";
import test from "node:test";
import {
  beginHand,
  createTexasTable,
  onTexasAction,
  tickPlaying,
} from "../../../game-server/src/games/holdem/engine";
import { OP } from "../../../game-server/src/games/holdem/op";
import { PUSH } from "../../../game-server/src/messages";
import { cutDeck, shuffle, shuffleAndCut } from "../../../game-server/src/core/cards/deck";
import { seedRooms } from "../../../cache/rpc/seed";
import { NiuniuGame } from "../../../game-server/src/games/niuniu/NiuniuGame";
import { begin as beginNiuniu } from "../../../game-server/src/games/niuniu/engine";
import { ZjhGame } from "../../../game-server/src/games/zjh/ZjhGame";
import { beginHand as beginZjh } from "../../../game-server/src/games/zjh/engine";
import { SssGame } from "../../../game-server/src/games/sss/SssGame";
import { begin as beginSss } from "../../../game-server/src/games/sss/engine";
import { SgayGame } from "../../../game-server/src/games/sgay/SgayGame";
import { begin as beginSgay } from "../../../game-server/src/games/sgay/engine";
import { MahjongGame } from "../../../game-server/src/games/mahjong/MahjongGame";
import { begin as beginMahjong } from "../../../game-server/src/games/mahjong/engine";
import {
  beginFairHand,
  currentFairCode,
  fairCodeDetail,
  fairCodeList,
  finishFairHand,
} from "../../../game-server/src/core/fair/fair-code";

export function proofFixture(count = 2) {
  const table = createTexasTable(700010, 19, { small_blind: 10, big_blind: 20 });
  table.observers.push({ uid: 99, name: "watcher" });
  for (let index = 0; index < count; index += 1)
    table.members.push({ uid: index + 1, name: "player" + index, point: 1000, pos: index });
  const messages = [];
  const io = {
    env: "dev",
    send() {},
    forEachPlayer() {},
    broadcast(msgid, payload) {
      messages.push({ msgid, payload });
    },
  };
  beginHand(io, table);
  return { table, io, messages };
}

test("a cut rotates the actual cards, retaining every duplicate and both packet orders", () => {
  const cards = [5, 5, 1, 2, 3];
  assert.deepEqual(cutDeck(cards, 2), { deck: [1, 2, 3, 5, 5], cutCardIndex: 2 });
  assert.deepEqual(cards, [5, 5, 1, 2, 3]);
  // The high draw leaves the shuffle unchanged and cuts just before the last card.
  assert.deepEqual(shuffleAndCut(cards, () => 0.999), {
    deck: [3, 5, 5, 1, 2], cutCardIndex: 4,
  });
  assert.equal(shuffleAndCut(cards, () => 0).cutCardIndex, 1);
  assert.deepEqual(shuffle(cards, () => 0.999, 2), [1, 2, 3, 5, 5]);
  for (const invalid of [-1, 1.5, cards.length]) assert.throws(() => cutDeck(cards, invalid));
});

test("old proofs do not borrow a new cut from the current shoe", () => {
  const table = {
    roomId: 1, roomType: 19, currentInning: 1, hand: { deck: [3, 4, 5, 6] },
    cutCardIndex: undefined as number | undefined,
  };
  beginFairHand({ broadcast() {} }, table, [{ uid: 1, pos: 0 }], 2);
  finishFairHand(table, []);
  table.cutCardIndex = 3;
  assert.equal(JSON.parse(fairCodeDetail(table, 1, 1)!.roomConfig).cutCardIndex, 0);
});

test("ordinary card tables and Mahjong walls announce their real cut once per hand", () => {
  const configs = seedRooms();
  for (const type of [24, 25, 26, 27, 28, 30, 32]) {
    const cfg = configs.find((r) => r.room_type === type)!;
    const room = 700000 + type;
    const cuts: unknown[] = [];
    const io = {
      env: "dev",
      broadcast(id: number, body: unknown) {
        if (id === PUSH.QIPAI_RESULT) cuts.push(body);
      },
      forEachPlayer() {},
      sendUser() {},
    };
    const seats = (count = 2) =>
      Array.from({ length: count }, (_, pos) => ({
        uid: pos + 1, pos, name: "p" + pos, state: 2, point: 100000, bot: false,
      }));
    const open = () => {
      if (type === 24) {
        const table = new NiuniuGame().createTable(room, type, cfg);
        table.members = seats();
        beginNiuniu(io, table);
        return table.hand!;
      }
      if (type === 25) {
        const table = new ZjhGame().createTable(room, type, cfg);
        table.members = seats();
        beginZjh(io, table);
        return table.hand!;
      }
      if (type === 27) {
        const table = new SssGame().createTable(room, type, cfg);
        table.members = seats();
        beginSss(io, table);
        return table.hand!;
      }
      if (type === 32) {
        const table = new SgayGame().createTable(room, type, cfg);
        table.members = seats();
        beginSgay(io, table);
        return table.hand!;
      }
      const table = new MahjongGame().createTable(room, type, cfg);
      table.members = seats(table.roomRules.maxPeople);
      beginMahjong(io, table);
      return table.hand!;
    };
    const { cutCardIndex, deck } = open();
    assert.ok(cutCardIndex && cutCardIndex > 0 && cutCardIndex < deck.length);
    assert.deepEqual(cuts, [type === 24 ? { pos: -1, cutCardIndex } : cutCardIndex]);
  }
});

test("local fair exists before betting; sealed replace is refused mid-hand", () => {
  const { table, messages } = proofFixture();
  // Defer persistence: no blockchain notify until settle commits the final hand.
  assert.equal(
    messages.findIndex((message) => message.msgid === PUSH.DZPK_PUSH_BLOCKCHAIN_NOTIFY),
    -1,
  );
  const betAt = messages.findIndex((message) => message.msgid === PUSH.DZPK_ACTION_BET_PUSH);
  assert.ok(betAt >= 0);
  const cut = messages.filter((message) => message.msgid === PUSH.QIPAI_RESULT);
  assert.equal(cut.length, 1);
  assert.ok(messages.indexOf(cut[0]) < betAt);
  assert.ok(Number.isInteger(cut[0].payload) && cut[0].payload > 0 && cut[0].payload < 52);
  assert.equal(table.hand.cutCardIndex, cut[0].payload);
  assert.deepEqual(table.hand.participants.flatMap((p) => p.hole), table.hand.deck.slice(0, 4));
  const local = table.fairCodes.get(1);
  assert.ok(local);
  const code = local.notarizationCode;
  for (const uid of [1, 99]) {
    const detail = fairCodeDetail(table, uid, 1);
    assert.equal(JSON.parse(detail.roomConfig).cutCardIndex, cut[0].payload);
    assert.equal(detail.pokerList.length, 52);
    assert.equal(detail.pokerList.map((card) => card.encryptedStr).join(""), code);
    assert.ok(
      detail.pokerList.every(
        (card) => card.secretKey === "" && JSON.parse(card.pokerInfo).index < 0,
      ),
    );
  }
  const before = table.fairCodes.get(1);
  beginFairHand(
    {
      broadcast() {
        assert.fail("cannot publish a replacement commitment without replace");
      },
    },
    table,
    table.members,
    2,
  );
  assert.equal(table.fairCodes.get(1), before);
  assert.equal(currentFairCode(table, 99).notarizationCode, code);
});

test("normal and all-in runouts: final fair matches board and precedes remaining-street broadcasts", () => {
  for (const allIn of [false, true]) {
    const { table, io, messages } = proofFixture();
    messages.length = 0;
    const local = table.fairCodes.get(1);
    assert.ok(local);
    const expectedBoard = [5, 6, 7, 9, 11].map(
      (index) => JSON.parse(local.pokerList[index].pokerInfo).index,
    );
    let turns = 0;
    while (table.phase === "playing" && turns++ < 30) {
      if (table.hand.street === "BET_TURN" && table.hand.insurance?.offers.size) {
        tickPlaying(io, table, table.hand.deadline);
        continue;
      }
      const actor = table.members.find((member) => member.uid === table.hand.actorUid);
      const operation = allIn
        ? OP.ALL_IN
        : table.hand.currentBet > actor.streetBet
          ? OP.FOLLOW
          : OP.PASS;
      onTexasAction(
        io,
        table,
        { userId: actor.uid },
        { uid: actor.uid, operation, operationData: 0 },
      );
    }
    assert.ok(turns < 30);
    assert.deepEqual(table.history[0].firstGameList[0].commonPoker, expectedBoard);
    const detail = fairCodeDetail(table, 99, 1);
    assert.ok(detail);
    assert.equal(JSON.parse(detail.roomConfig).cutCardIndex, local.cutCardIndex);
    for (const card of detail.pokerList.filter((row) => row.secretKey)) {
      const decipher = createDecipheriv("aes-256-ecb", Buffer.from(card.secretKey, "utf8"), null);
      const decoded = Buffer.concat([
        decipher.update(card.encryptedStr, "base64"),
        decipher.final(),
      ]).toString("utf8");
      assert.equal(decoded, card.pokerInfo);
    }
    // Final commitment covers holes + burns/board used in the runout.
    assert.equal(detail.pokerList.filter((row) => row.secretKey).length, 9);
    if (allIn) {
      const notifyAt = messages.findIndex(
        (message) => message.msgid === PUSH.DZPK_PUSH_BLOCKCHAIN_NOTIFY,
      );
      const flopAt = messages.findIndex((message) => message.msgid === PUSH.DZPK_DEAL_FAN_PUSH);
      assert.ok(notifyAt >= 0, "final fair notify must publish");
      assert.ok(flopAt >= 0, "all-in runout must broadcast flop");
      assert.ok(notifyAt < flopAt, "fair commit must precede remaining board broadcast");
    }
  }
});
test("folded opponent holes, undealt board, and all remaining deck keys stay private", () => {
  const { table, io } = proofFixture();
  const folded = table.hand.actorUid;
  onTexasAction(io, table, { userId: folded }, { uid: folded, operation: OP.ABANDON });
  const own = fairCodeDetail(table, folded, 1);
  const watcher = fairCodeDetail(table, 99, 1);
  assert.equal(own.pokerList.filter((card) => card.secretKey).length, 2);
  assert.equal(watcher.pokerList.filter((card) => card.secretKey).length, 0);
  assert.ok(watcher.pokerList.slice(4).every((card) => card.secretKey === ""));
  assert.equal(fairCodeDetail(table, 123, 1), null);
  assert.deepEqual(fairCodeList(table, 123), []);
  assert.equal(fairCodeList(table, 99)[0].status, 10);
  assert.equal(fairCodeList(table, 99)[0].notarizationCode, "");
});

test("development proofs expire and production proofs wait for persistence", () => {
  const { table, io } = proofFixture();
  finishFairHand(table, []);
  table.fairCodes.get(1).finishedAt = Date.now() - 25 * 60 * 60 * 1000;
  assert.equal(fairCodeDetail(table, 1, 1), null);
  table.currentInning = 2;
  beginFairHand({ ...io, env: "prod" }, table, table.members, 2);
  assert.equal(table.fairCodes.size, 1);
  assert.equal(table.fairPersistence.pending.size, 1);
});

test("proof history keeps at most 128 hands including the current hand", () => {
  const { table, io } = proofFixture();
  for (let inning = 2; inning <= 131; inning += 1) {
    finishFairHand(table, []);
    table.currentInning = inning;
    beginFairHand(io, table, table.members, 2);
  }
  assert.equal(table.fairCodes.size, 128);
  assert.equal(fairCodeList(table, 99).length, 128);
  assert.equal(fairCodeDetail(table, 99, 3), null);
  assert.equal(fairCodeDetail(table, 99, 4).currentInning, 4);
  assert.equal(currentFairCode(table, 99).currentInning, 131);
});
