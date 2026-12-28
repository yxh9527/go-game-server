import assert from "node:assert/strict";
import { createDecipheriv } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import {
  fairCodeDetail,
  flushFairProof,
  restoreFairProof,
} from "../../../game-server/src/core/fair/fair-code";
import type { FairPokerInfo, StoredFairProof } from "../../../game-server/src/core/fair/types";
import type { BairenEngineIO } from "../../../game-server/src/core/hundred/bairen/types";
import { HundredBlackjackGame } from "../../../game-server/src/games/hundred-blackjack/HundredBlackjackGame";
import { makeShoe } from "../../../game-server/src/games/hundred-blackjack/hand";
import type { HundredBlackjackTable } from "../../../game-server/src/games/hundred-blackjack/types";
import { HundredMahjongGame } from "../../../game-server/src/games/hundred-mahjong/HundredMahjongGame";
import { HundredNiuniuGame } from "../../../game-server/src/games/hundred-niuniu/HundredNiuniuGame";
import { HundredZjhGame } from "../../../game-server/src/games/hundred-zjh/HundredZjhGame";
import { PUSH } from "../../../game-server/src/messages";

const source = readFileSync(
  new URL("../../../static/client/2.0.1279/assets/main/index.88f4e.js", import.meta.url),
  "utf8",
).replace(/\['([A-Za-z_$][\w$]*)'\]/g, ".$1");
const begin = source.indexOf("q.PokerStackNumMap=((");
const end = source.indexOf(";var Z=cc.", begin);
assert.ok(begin >= 0 && end > begin, "find the shipped verifier's group map");
const context = {
  q: {},
  A: null,
  K: {
    GameID: {
      BAIREN_DZPK: 50,
      BAIREN_ZJH: 51,
      BAIREN_NN: 52,
      BR_BJL: 58,
      BR_LHD: 59,
      BR_BJK: 60,
      BLACKJACK: 31,
      BR_QP_MJ: 62,
    },
  },
};
const groups: Record<number, { action: string; pos: number }[]> = runInNewContext(
  source.slice(begin, end),
  context,
);

const cases = [
  { game: new HundredZjhGame(), modes: [1, 2, 3, 4, 5], deckSize: 52 },
  { game: new HundredNiuniuGame(), modes: [1, 2, 3, 4, 5], deckSize: 52 },
  { game: new HundredBlackjackGame(), modes: [0], deckSize: 312 },
  { game: new HundredMahjongGame(), modes: [0, 1], deckSize: 40 },
];

for (const { game, modes, deckSize } of cases)
  for (const mode of modes) {
    test(`${game.id}/${mode}: durable replay shows exactly the physical cards grouped by the native verifier`, async () => {
      const type = game.roomType;
      const table = game.createTable(1400001, type, { play_mode: mode });
      table.agentId = 7;
      const messages: number[] = [],
        writes: StoredFairProof[] = [];
      let viewing = mode % 2 === 1;
      const privateReplay = viewing;
      let release!: () => void;
      const stored = new Promise<void>((resolve) => {
        release = resolve;
      });
      const io: BairenEngineIO = {
        env: "prod",
        broadcast(id) {
          messages.push(id);
        },
        sendUser() {},
        forEachPlayer(visit) {
          if (viewing) visit({ userId: 42 });
        },
        async writeFairProof(proof) {
          writes.push(structuredClone(proof));
          await stored;
        },
      };
      const start = type === 60 ? 5 : 0;
      if (type === 60) {
        // Keep a valid six-deck shoe with previously consumed positions,
        // repeated ranks, and low initial cards so this round has supplements.
        const opening = [40, 41, 42, 43, 44, 1, 2, 3, 4, 1, 2, 3, 4, 9, 10, 11, 12, 9, 10, 11, 12];
        const remaining = makeShoe();
        for (const card of opening) remaining.splice(remaining.indexOf(card), 1);
        (table as HundredBlackjackTable).blackjackShoe = {
          cards: [...opening, ...remaining],
          cursor: start,
          cutIndex: 260,
          cutCardIndex: 23,
        };
      }

      const inning = table.inning;
      // Opening only deals locally; fair proof waits until SHOWDOWN finalizes.
      await game.engine.tick(io, table);
      assert.equal(writes.length, 0);
      assert.ok(messages.includes(PUSH.DEAL_CARDS_AND_ODDS));
      const opened = game.enterSnapshot(table, { userId: 42, wallet: 10000 });
      assert.notEqual(opened.state, game.engine.PHASE.IDLE);
      assert.ok(table.hand);
      assert.equal(opened.cutCardIndex, table.hand.cutCardIndex);

      for (let i = 0; i < 8 && writes.length === 0; i++) {
        await game.engine.tick(io, table, table.phaseEndsAt + 1);
      }
      assert.equal(writes.length, 1, "SHOWDOWN commits the finalized shoe once");
      assert.equal(writes[0].pokerList.length, deckSize);
      assert.equal(table.state, game.engine.PHASE.SHOWDOWN);
      assert.equal(fairCodeDetail(table, 42, inning, true), null);

      const checkLateViewers = type === 51 && mode === 1;
      if (checkLateViewers) {
        game.enter(table, { userId: 43, wallet: 10000 });
        assert.deepEqual(game.enterSnapshot(table, { userId: 43, wallet: 10000 }).areaOdds, {});
      }
      const blockedState = table.state;
      await game.engine.tick(io, table, table.phaseEndsAt + 1);
      assert.equal(table.state, blockedState, "the showdown clock cannot advance");
      const notifyBefore = messages.filter((id) => id === PUSH.DZPK_PUSH_BLOCKCHAIN_NOTIFY).length;
      release();
      await flushFairProof(table);
      if (checkLateViewers) {
        assert.equal(
          messages.filter((id) => id === PUSH.DZPK_PUSH_BLOCKCHAIN_NOTIFY).length,
          notifyBefore,
          "including a new viewer waits for the newer stored version",
        );
        await flushFairProof(table);
      }
      assert.ok(messages.includes(PUSH.DZPK_PUSH_BLOCKCHAIN_NOTIFY));
      assert.equal(
        fairCodeDetail(table, 42, inning)?.pokerList.length,
        privateReplay ? 0 : undefined,
      );
      if (checkLateViewers) {
        game.enter(table, { userId: 44, wallet: 10000 });
        assert.equal(game.enterSnapshot(table, { userId: 44, wallet: 10000 }).state, blockedState);
        await flushFairProof(table);
        for (const uid of [43, 44]) table.playerSessions.delete(uid);
      }
      // Capture the audience at SHOWDOWN commit even if they leave before settlement.
      viewing = false;
      for (let i = 0; i < 16 && !game.engine.historyDetail(table, 42, inning); i++) {
        await game.engine.tick(io, table, table.phaseEndsAt + 1);
        await flushFairProof(table);
      }
      const replay = game.engine.historyDetail(table, 42, inning);
      assert.ok(replay);
      assert.equal(Boolean(game.engine.historyDetail(table, 99, inning)), !privateReplay);
      const saved = writes.at(-1)!;
      assert.ok(saved.finishedAt);
      assert.equal(saved.notarizationCode, writes[0].notarizationCode);
      if (checkLateViewers) {
        for (const uid of [43, 44]) {
          assert.ok(saved.viewers?.includes(uid));
          assert.ok(game.engine.historyDetail(table, uid, inning));
        }
      }
      const restored = { roomType: type, fairCodes: new Map([[inning, restoreFairProof(saved)]]) };
      assert.equal(fairCodeDetail(restored, 99, inning), null);
      const detail = fairCodeDetail(restored, 42, inning, !privateReplay);
      assert.ok(detail);
      const cut = JSON.parse(detail.roomConfig).cutCardIndex;
      assert.ok(cut > 0 && cut < deckSize);
      assert.equal(cut, writes[0].cutCardIndex);
      if (type === 60) assert.equal(cut, 23);
      assert.equal(
        detail.pokerList.map((card) => card.encryptedStr).join(""),
        writes[0].notarizationCode,
      );
      const shown: Record<string, number[]> = {};
      let physical = start;
      for (const card of detail.pokerList) {
        const info: FairPokerInfo = JSON.parse(card.pokerInfo);
        if (!card.secretKey) {
          assert.equal(info.index, -1);
          assert.equal(info.action, "");
          continue;
        }
        const decipher = createDecipheriv("aes-256-ecb", Buffer.from(card.secretKey), null);
        const decoded = JSON.parse(
          Buffer.concat([
            decipher.update(Buffer.from(card.encryptedStr, "base64")),
            decipher.final(),
          ]).toString(),
        );
        assert.deepEqual(info, decoded);
        assert.equal(card.position, ++physical);
        const nativeGroup = groups[type].find(({ action }) => info.action.includes(action));
        assert.ok(nativeGroup);
        (shown[nativeGroup.action.slice(0, -1)] ||= []).push(info.index);
      }
      assert.deepEqual(shown, replay.showdownPokers);
      if (type === 60) {
        assert.ok(physical - start > 8, "actual supplements must be in the proof");
        assert.equal(JSON.parse(detail.pokerList[0].pokerInfo).cutPos, 260);
      }
    });
  }
