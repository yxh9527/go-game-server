import test from "node:test";
import assert from "node:assert/strict";
import {
  projectSeatMessage,
  restoreSeatRequest,
  needsSeatViewRefresh,
} from "../../../game-server/src/core/seat/view";
import type {
  SeatViewTable,
  SeatViewSession,
  SeatViewRow,
} from "../../../game-server/src/core/seat/types";
import type { RoomState, PlayerSession } from "../../../shared/types";
import zjh from "../../../game-server/src/games/zjh/config";
import niuniu from "../../../game-server/src/games/niuniu/config";
import sss from "../../../game-server/src/games/sss/config";
import sgay from "../../../game-server/src/games/sgay/config";
import blackjack from "../../../game-server/src/games/blackjack/config";
import { BlackjackGame } from "../../../game-server/src/games/blackjack/BlackjackGame";

function fixture(config: NonNullable<SeatViewTable["config"]> & { id: string } = zjh) {
  const table: SeatViewTable = {
    kind: "normal",
    gameId: config.id,
    config,
    agentId: 7,
    roomId: 700001,
    roomRules: { maxPeople: 7 },
    members: [
      { uid: 42, pos: 2, point: 1000 },
      { uid: 43, pos: 6, point: 1000 },
    ],
  };
  const session: SeatViewSession = { userId: 99 };
  return { table, session, room: table as unknown as RoomState, player: session as PlayerSession };
}

test("seat projection contracts keep unknown wire data and rotate only original integer coordinate fields", () => {
  for (const config of [zjh, niuniu, sss, blackjack, sgay]) {
    const game = config.id,
      f = fixture(config),
      cards = [-1, -1, -1],
      rows = [
        { uid: 42, pos: 2, displaySeat: 2, cardList: cards },
        { uid: 43, pos: 6, cardList: cards },
      ];
    const input = {
      memberList: rows,
      memberDeskInfos: rows,
      bankerPos: 6,
      players: rows,
      actionList: rows,
      settleList: rows,
    };
    const before = structuredClone(input),
      projected = projectSeatMessage(f.room, f.player, 2206, input) as SeatViewRow;
    const expected = game === "blackjack" ? 6 : 0;
    assert.equal((projected.memberList as { pos: number }[])[0].pos, game === "blackjack" ? 3 : 0);
    // Blackjack sorts the projected room seats, while deal/snapshot arrays retain their order.
    assert.equal(
      (projected.memberDeskInfos as { pos: number; cardList: unknown }[])[0].pos,
      expected,
    );
    assert.equal((projected.memberDeskInfos as { cardList: unknown }[])[0].cardList, cards);
    assert.equal(projected.bankerPos, game === "zjh" ? 4 : 6);
    for (const field of ["players", "actionList", "settleList"]) {
      if (game === "blackjack") assert.deepEqual(projected[field], [
        { ...rows[0], pos: 6, displaySeat: 6 }, { ...rows[1], pos: 3 },
      ]);
      else assert.equal(projected[field], rows);
    }
    assert.deepEqual(input, before);
    assert.equal(f.table.members[0].pos, 2);
    const boundary = [
      null,
      0,
      "2",
      { pos: "2" },
      { pos: -1 },
      { pos: 7 },
      { pos: 1.5 },
      { pos: NaN },
      { displaySeat: 2 },
    ];
    const mapped = projectSeatMessage(f.room, f.player, 2202, boundary) as (
      SeatViewRow | null | number | string
    )[];
    assert.deepEqual(mapped.slice(0, 8), boundary.slice(0, 8));
    assert.equal((mapped[8] as SeatViewRow).displaySeat, game === "blackjack" ? 6 : 2);
    const request = { position: 0, pos: "2", untouched: cards },
      restored = restoreSeatRequest(f.room, f.player, 5003, request) as SeatViewRow;
    assert.equal(restored.position, game === "blackjack" ? 3 : 2);
    assert.equal(restored.pos, "2");
    assert.equal(restored.untouched, cards);
    assert.equal(request.position, 0);
    assert.equal(projectSeatMessage(f.room, f.player, 3746, input), input);
    assert.equal(restoreSeatRequest(f.room, f.player, 5004, request), request);
  }
  const f = fixture(),
    verify = () => {
      // @ts-expect-error Wire message IDs are numeric.
      projectSeatMessage(f.room, f.player, "2206", {});
      // @ts-expect-error Uninterpreted wire output does not promise a memberList shape.
      projectSeatMessage(f.room, f.player, 2206, {}).memberList;
      // @ts-expect-error A restore preserves unknown fields without promising position is numeric.
      restoreSeatRequest(f.room, f.player, 5003, { position: "2" }).position;
      // @ts-expect-error Original member coordinates have a numeric provider contract.
      const member: SeatViewTable["members"][number] = { pos: "2", point: 1 };
      void member;
    };
  void verify;
});

test("seat offsets remain owned by each original connection and reset only at the original room and hand boundaries", () => {
  const f = fixture();
  f.table.members.unshift(
    { uid: 41, pos: 0, point: 0 },
    { uid: 40, pos: 1, point: 1, carryDeadline: 1 },
  );
  projectSeatMessage(f.room, f.player, 2206, {});
  assert.equal(f.session.seatView!.offset, 2);
  const original = f.session.seatView;
  f.table.hand = { participants: [{ uid: 43 }] };
  f.table.members[2].pendingDeparture = true;
  assert.equal(needsSeatViewRefresh(f.room, f.player), false);
  assert.equal(f.session.seatView, original);
  const fresh: PlayerSession = { userId: 100 };
  projectSeatMessage(f.room, fresh, 2206, {});
  assert.equal(fresh.seatView!.offset, 6);
  f.table.hand = null;
  assert.equal(needsSeatViewRefresh(f.room, f.player), true);
  projectSeatMessage(f.room, f.player, 2206, {});
  assert.equal(f.session.seatView!.offset, 6);
  f.table.agentId = 8;
  f.table.members = [{ uid: 50, pos: 4, point: 100 }];
  projectSeatMessage(f.room, f.player, 2206, {});
  assert.equal(f.session.seatView!.key, "8/zjh/700001");
  assert.equal(f.session.seatView!.offset, 4);
  assert.equal(fresh.seatView!.offset, 6);
  f.table.members = [];
  projectSeatMessage(f.room, f.player, 2206, {});
  assert.equal(f.session.seatView!.offset, 0);
});

test("casino point payloads keep carried and wallet semantics and bypass ordinary seat projection", () => {
  const f = fixture(blackjack);
  f.table.playMode = 1;
  f.session.userId = 42;
  f.session.wallet = 300;
  const member = Object.assign(f.table.members[0], { casinoWalletSession: f.session as SeatViewSession | null });
  assert.equal(projectSeatMessage(f.room, f.player, 9212, { point: 12 }), 1300);
  member.casinoWalletSession = null;
  assert.equal(projectSeatMessage(f.room, f.player, 9212, { point: 12 }), 1000);
  f.session.userId = 99;
  assert.equal(projectSeatMessage(f.room, f.player, 9212, { point: 12 }), 12);
  assert.equal(projectSeatMessage(f.room, f.player, 9212, 13), 13);
  const marker = { raw: true };
  assert.equal(projectSeatMessage(f.room, f.player, 9212, { point: marker }), marker);
  const payload = { pos: 2 };
  assert.equal(projectSeatMessage(f.room, f.player, 2206, payload), payload);
  assert.equal(restoreSeatRequest(f.room, f.player, 5003, payload), payload);
  assert.equal(needsSeatViewRefresh(f.room, f.player), false);
  assert.equal(f.session.seatView, undefined);
});

test("two versions of the same game project each desk's wire copy with its own config", () => {
  const old = new BlackjackGame(), next = new BlackjackGame();
  next.config = {
    ...old.config,
    seatView: () => ({ positionMessages: [4553], extraSeatLists: ["players"] }),
  };
  const payload = { players: [{ uid: 42, pos: 1, displaySeat: 1, cardList: [-1, -1] }] };
  const desk = (game: BlackjackGame, id: number) => {
    const room = game.createTable(id, 31, {}) as unknown as RoomState;
    Object.assign(room, { members: [{ uid: 42, pos: 1, point: 1000 }] });
    const player: PlayerSession = { userId: 99 };
    projectSeatMessage(room, player, 2206, {});
    return {
      snapshot: () => projectSeatMessage(room, player, 4553, payload) as typeof payload,
      sit: (pos: number) => restoreSeatRequest(room, player, 5003, { pos }),
    };
  };
  const previous = desk(old, 700001), updated = desk(next, 700002);
  assert.deepEqual(updated.snapshot().players[0], { ...payload.players[0], pos: 0 });
  assert.deepEqual(previous.snapshot().players[0], { ...payload.players[0], pos: 2, displaySeat: 2 });
  assert.deepEqual(updated.sit(0), { pos: 1 });
  assert.deepEqual(previous.sit(2), { pos: 1 });
  assert.equal(updated.snapshot().players[0].cardList, payload.players[0].cardList);
  assert.equal(payload.players[0].pos, 1);
});
