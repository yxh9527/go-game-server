import { setTimeout as sleep } from "node:timers/promises";
import { PUSH, SEND } from "../../../game-server/src/messages";
import { OP as holdem } from "../../../game-server/src/games/holdem/op";
import {
  ZJH_OP as zjh,
  ZJH_PUSH as zp,
  ZJH_SEND as zs,
} from "../../../game-server/src/games/zjh/messages";
import { PUSH as np, SEND as ns } from "../../../game-server/src/games/niuniu/messages";
import {
  PUSH as bp,
  SEND as bs,
  STATE as blackjack,
} from "../../../game-server/src/games/blackjack/messages";
import { PUSH as sp, SEND as ss } from "../../../game-server/src/games/sgay/messages";
import { PUSH as tp, SEND as ts } from "../../../game-server/src/games/sss/messages";
import { OP as mahjong, PROTOCOL } from "../../../game-server/src/games/mahjong/messages";
import { object } from "../player-smoke";
import { remaining, reserve, type RoomRun } from "./context";
import { pick, PlayerError, rows, uidOf, value, type Action, type Frame, type Row } from "./wire";

const settlement = new Map([
  [19, PUSH.DZPK_INNING_RESULT_PUSH],
  [25, zp.INNING_RESULT],
  [24, np.SETTLE],
  [31, bp.SETTLE],
  [32, sp.SETTLE],
  [27, tp.SETTLE],
  [26, PROTOCOL.jsmj.settle],
  [28, PROTOCOL.csmj.settle],
  [30, PROTOCOL.hzxl.settle],
]);
const choose = (id: number, label: string, body?: Row): Action => ({ id, label, body });
const names = (options: Record<string, number>, id: number) =>
  Object.keys(options).find((k) => options[k] === id) ?? String(id);
const nums = (raw: unknown) =>
  Array.isArray(raw) ? raw.filter((item): item is number => value(item) !== undefined) : [];
const own = (items: unknown, uid: number) => rows(items).find((row) => uidOf(row) === uid);

function adapter(run: RoomRun, conf: Row) {
  const { roomType, uid, rng, limits } = run;
  const history = new Set<string>();
  let actors: number[] = [];
  let blackjackKey = "";
  let mahjongCards: number[] = [];
  let que = 0;
  const suit = (card: number) => (card < 27 ? Math.floor(card / 9) + 1 : 4);
  return (frame: Frame): Action[] => {
    const body = object(frame.body);
    if (frame.id === PUSH.NIUNIU_CURRENT_INNING_BEGIN_INFO) {
      actors = nums(body.uidList);
      history.clear();
      blackjackKey = "";
      mahjongCards = [];
      que = 0;
    }
    if (roomType === 19 && frame.id === PUSH.DZPK_OPERATION_PUSH)
      return rows(frame.body).flatMap((row) => {
        const op = Number(row.operation),
          cost = value(row.data) ?? 0;
        if (
          ![
            holdem.ABANDON,
            holdem.PASS,
            holdem.FOLLOW,
            holdem.BET,
            holdem.ADD,
            holdem.ALL_IN,
          ].includes(op as never)
        )
          return [];
        if ((op === holdem.ALL_IN ? Number(row.playerAmount) : cost) > limits.maxSingle) return [];
        return [
          choose(SEND.DZPK_SEND_ACTION, names(holdem, op), {
            uid,
            operation: op,
            operationData: [holdem.BET, holdem.ADD].includes(op as never) ? cost / 100 : 0,
          }),
        ];
      });
    if (roomType === 25) {
      if (
        frame.id === zp.ACTION_BET &&
        [zjh.FOLD, zjh.DISUSE].includes(Number(body.operation) as never)
      )
        actors = actors.filter((id) => id !== Number(body.uid));
      if (frame.id !== zp.OPERATION) return [];
      return rows(frame.body).flatMap((row) => {
        const op = Number(row.operation),
          opt = object(row.data),
          cost = value(opt.score) ?? 0;
        const targetUid = pick(
          actors.filter((id) => id !== uid),
          rng,
        );
        if (
          opt.isEnable !== true ||
          cost > limits.maxSingle ||
          ![zjh.FOLD, zjh.CALL, zjh.RAISE, zjh.LOOK, zjh.COMPARE, zjh.ALL_IN].includes(
            op as never,
          ) ||
          (op === zjh.COMPARE && !targetUid)
        )
          return [];
        return [
          choose(zs.ACTION, names(zjh, op), {
            uid,
            operation: op,
            ...([zjh.CALL, zjh.RAISE, zjh.COMPARE, zjh.ALL_IN].includes(op as never) && {
              operationData: cost / 100,
            }),
            ...(op === zjh.COMPARE && { targetUid }),
          }),
        ];
      });
    }
    if (roomType === 24) {
      const deal = own(frame.body, uid);
      if (frame.id === np.DEAL && deal && !history.has("GRAB")) {
        history.add("GRAB");
        const max = value(deal.grabBankerMax) ?? 0;
        return Array.from({ length: Math.min(2, max) + 1 }, (_, count) =>
          choose(ns.GRAB, "GRAB", { count }),
        );
      }
      if (frame.id === np.RAISE && uid !== Number(body.bankerId) && !history.has("BET")) {
        history.add("BET");
        const ante = Number(object(conf.qznnParams ?? conf.niuniuParams).ante ?? conf.ante);
        return nums(body.bettingMultiples)
          .filter((multiple, index) =>
            Number.isFinite(ante) ? ante * multiple <= limits.maxSingle : index === 0,
          )
          .map((multiple) => choose(ns.BET, "BET", { multiple }));
      }
      if (
        frame.id === np.REVEAL &&
        Object.keys(object(body.niuInfo)).length &&
        !history.has("SHOW")
      ) {
        history.add("SHOW");
        return [choose(ns.SHOW, "SHOW")];
      }
      return [];
    }
    if (roomType === 31) {
      if (![bp.STATE, bp.ACTION, bp.SNAPSHOT].includes(frame.id as never)) return [];
      const player = own(body.players, uid);
      if (!player) return [];
      const betKey = "BET-" + String(body.currentInning);
      if (body.gameState === blackjack.BET && !Number(player.mainBet) && !history.has(betKey)) {
        history.add(betKey);
        const ante = value(object(conf.bj21Params).ante);
        return ante && ante <= Math.min(Number(player.point), limits.maxSingle)
          ? [choose(bs.BET, "BET", { betAmount: ante })]
          : [];
      }
      const hand = rows(player.hands)[Number(player.currentHandIndex)] ?? {};
      const key = JSON.stringify([
        body.gameState,
        body.stateDeadline,
        player.currentHandIndex,
        hand.cards,
        player.insuranceOperated,
      ]);
      if (
        key === blackjackKey ||
        !Array.isArray(player.availableActions) ||
        !player.availableActions.length
      )
        return [];
      blackjackKey = key;
      const available = new Set(player.availableActions);
      if (available.has("INSURANCE_SKIP")) {
        return [
          choose(bs.INSURANCE, "INSURANCE_SKIP", { buyInsurance: false }),
          ...(available.has("INSURANCE_BUY")
            ? [choose(bs.INSURANCE, "INSURANCE_BUY", { buyInsurance: true })]
            : []),
        ];
      }
      const actions = { HIT: bs.HIT, STAND: bs.STAND, DOUBLE: bs.DOUBLE, SPLIT: bs.SPLIT };
      const points = value(hand.pointValue) ?? 0;
      const ranks = nums(hand.cards).map((card) => card % 13);
      const split = ranks.length === 2 && ranks[0] === ranks[1] && [0, 7].includes(ranks[0]);
      const preferred =
        available.has("SPLIT") && split
          ? "SPLIT"
          : available.has("DOUBLE") && points === 11
            ? "DOUBLE"
            : points >= 17
              ? "STAND"
              : "HIT";
      return Object.entries(actions)
        .filter(([action]) => available.has(action))
        .map(([action, id]) => ({ ...choose(id, action), preferred: action === preferred }));
    }
    if (roomType === 32) {
      if (frame.id === sp.OPERATION && !history.has("BET")) {
        const opt = object(rows(frame.body)[0]?.data);
        const ante = value(opt.ante);
        if (opt.isEnable !== true || !ante) return [];
        history.add("BET");
        return Array.from(
          {
            length: Math.min(3, Number(opt.maxMultiple) || 0, Math.floor(limits.maxSingle / ante)),
          },
          (_, index) => choose(ss.ACTION, "BET", { uid, operation: 1, operationData: index + 1 }),
        );
      }
      const cards = nums(own(frame.body, uid)?.cardList);
      if (
        frame.id === sp.DEAL &&
        cards.length === 3 &&
        cards.every((card) => card >= 0) &&
        !history.has("SHOW")
      ) {
        history.add("SHOW");
        return [choose(ss.SHOW, "SHOW", { card: cards[2], isShow: true })];
      }
    }
    if (roomType === 27 && frame.id === tp.DEAL && !history.has("ARRANGE")) {
      const plans = rows(own(frame.body, uid)?.arrangementOptions).filter(
        (row) =>
          nums(row.front).length === 3 &&
          nums(row.middle).length === 5 &&
          nums(row.back).length === 5,
      );
      if (plans.length) history.add("ARRANGE");
      return plans
        .slice(0, 4)
        .map(({ front, middle, back }) => choose(ts.ARRANGE, "ARRANGE", { front, middle, back }));
    }
    if (![26, 28, 30].includes(roomType)) return [];
    const family = roomType === 26 ? "jsmj" : roomType === 28 ? "csmj" : "hzxl";
    const msg = PROTOCOL[family];
    if (frame.id === msg.deal || frame.id === 3860 || frame.id === 3859) {
      const cards = nums(own(body.players, uid)?.handCards ?? body.handCards);
      if (cards.length) mahjongCards = cards;
      if (frame.id === 3859 && !history.has("EXCHANGE")) {
        const groups = [1, 2, 3]
          .map((id) => mahjongCards.filter((card) => suit(card) === id))
          .filter((g) => g.length >= 3);
        if (groups.length) {
          history.add("EXCHANGE");
          return groups.map((g) => choose(3653, "EXCHANGE", { cards: g.slice(0, 3) }));
        }
      }
      if (frame.id === 3860 && !history.has("QUE")) {
        que = value(body.recommendQueType) ?? 1;
        history.add("QUE");
        return [choose(3652, "QUE", { type: que })];
      }
    }
    if ((frame.id !== msg.event && frame.id !== PROTOCOL.jsmj.first) || Number(body.uid) !== uid)
      return [];
    const type = Number(body.type),
      card = value(body.card);
    if (Array.isArray(body.handCards)) mahjongCards = nums(body.handCards).filter((c) => c >= 0);
    else if (
      type === mahjong.DRAW &&
      card !== undefined &&
      card >= 0 &&
      !body.isFlower &&
      !body.isHaiDiKeepSelf
    )
      mahjongCards.push(card);
    else {
      const removals =
        type === mahjong.CHI
          ? nums(body.chiUseCards)
          : card === undefined
            ? []
            : type === mahjong.PENG
              ? [card, card]
              : type === mahjong.DISCARD || type === mahjong.BU_GANG
                ? [card]
                : type === mahjong.AN_GANG
                  ? [card, card, card, card]
                  : type === mahjong.DIAN_GANG
                    ? [card, card, card]
                    : [];
      for (const removed of removals) {
        const index = mahjongCards.indexOf(removed);
        if (index >= 0) mahjongCards.splice(index, 1);
      }
    }
    const operatorList = rows(body.operatorList);
    const result = operatorList.flatMap((option) => {
      const op = Number(option.type);
      if (
        ![
          mahjong.HU,
          mahjong.PASS,
          mahjong.FIRST,
          mahjong.MID_HU,
          mahjong.PENG,
          mahjong.CHI,
          mahjong.AN_GANG,
          mahjong.BU_GANG,
          mahjong.DIAN_GANG,
          mahjong.BU,
          mahjong.DRAW,
        ].includes(op as never)
      )
        return [];
      const pair = Array.isArray(option.cards) ? option.cards[0] : undefined;
      return [
        choose(msg.action, names(mahjong, op), {
          type: op,
          card: option.card,
          ...(op === mahjong.CHI && { chiUseCards: pair }),
        }),
      ];
    });
    const discardTurn =
      [mahjong.CHI, mahjong.PENG].includes(type as never) ||
      (type === mahjong.DRAW && !body.isFlower && !body.isHaiDiCard);
    if (discardTurn) {
      const missing = mahjongCards.filter((c) => suit(c) === que);
      const legal = missing.length
        ? missing
        : body.ting && card !== undefined && card >= 0
          ? [card]
          : mahjongCards;
      const discard = pick([...new Set(legal.filter((c) => c >= 0 && c < 30))], rng);
      if (discard !== undefined)
        result.push(choose(msg.action, "DISCARD", { type: mahjong.DISCARD, card: discard }));
    }
    return result;
  };
}

export async function playSeat(run: RoomRun, conf: Row, afterJoin: number) {
  const { uid, wire, group, report, rng, state } = run;
  const settleId = settlement.get(run.roomType)!;
  const getSelf = (body: unknown) => {
    const items = object(body);
    return own(
      Array.isArray(body) ? body : (items.settleList ?? items.resultList ?? items.playerList),
      uid,
    );
  };
  state.stage = "seat-snapshot";
  const snapshot = await wire.next(
    afterJoin,
    (m) => m.id === PUSH.ROOM_INFO,
    10000,
    PUSH.ROOM_INFO,
  );
  const empty = rows(object(snapshot.body).memberList).filter(
    (seat) => !seat.userInfo && !uidOf(seat),
  );
  const seat = pick(empty, rng);
  if (!seat) throw new PlayerError("没有空座可用", "blocked");
  state.stage = "sit-down";
  const panel = object(
    (await wire.request(SEND.SEND_SITDOWN, { position: seat.pos }, PUSH.CARRYIN_RESULT)).body,
  );
  const max = Math.min(
    run.wallet,
    value(panel.accountBalance) ?? run.wallet,
    value(panel.carryMax) ?? run.wallet,
    value(panel.configCarryMax) ?? run.wallet,
    remaining(run),
    run.limits.maxSingle,
  );
  const amount = pick(
    run.carry.filter((n) => n >= Number(panel.carryMin) && n <= max),
    rng,
  );
  if (!amount) {
    wire.send(SEND.SEND_STANDUP);
    throw new PlayerError("没有符合带入上下限和资金预算的候选金额", "blocked");
  }
  state.stage = "carry-in";
  const ledger = report.forGroup(group);
  const releaseExposure = reserve(run, amount);
  report.event("carry-in-sent", { ...group, amount });
  const first = wire.cursor();
  const receipt = object(
    (
      await wire.request(
        SEND.SEND_CARRY_SCORE,
        { carryIn: amount / 100 },
        PUSH.CARRY_SCORE_RESULT,
        (body) => uidOf(object(body)) === uid,
      )
    ).body,
  );
  if (receipt.state !== 0) {
    releaseExposure(0);
    throw new PlayerError("带入被拒绝", "rejected", PUSH.CARRY_SCORE_RESULT, value(receipt.state));
  }
  if (receipt.carryIn !== amount || receipt.carryBalance !== amount)
    throw new PlayerError("带入回执金额不符", "accounting", PUSH.CARRY_SCORE_RESULT);
  ledger.carryIn += amount;
  ledger.tablePoints = amount;
  let release = releaseExposure,
    points = amount,
    cursor = first,
    inning = 0,
    actions = 0,
    completed = 0;
  const react = adapter(run, conf);
  state.stage = "play-seat";
  // Blood-flow can continue after a hu and uses the full wall.
  const deadline = () => Date.now() + run.timeout * (run.roomType === 30 ? 2 : 1);
  let end = deadline();
  let alreadyStood = false;
  const isStand = (frame: Frame) =>
    frame.id === PUSH.USER_STANDUP_ROOM && Number(frame.body) === uid;
  while (completed < run.rounds) {
    const frame = await wire.next(cursor, () => true, Math.max(0, end - Date.now()));
    cursor = frame.seq;
    state.msgid = frame.id;
    const body = object(frame.body);
    if (frame.id === PUSH.NIUNIU_CURRENT_INNING_BEGIN_INFO && nums(body.uidList).includes(uid)) {
      inning = value(body.currentInning) ?? 0;
      state.inning = inning;
      actions = 0;
    }
    const bjInning =
      run.roomType === 31 && own(body.players, uid) ? value(body.currentInning) : undefined;
    if (bjInning && bjInning !== inning) {
      inning = bjInning;
      state.inning = inning;
      actions = 0;
    }
    if (isStand(frame)) {
      alreadyStood = true;
      break;
    }
    if (frame.id === settleId) {
      const self = getSelf(frame.body);
      if (!self || !inning) continue;
      const net = value(self.score ?? self.finallyScore);
      const closing = value(self.point ?? self.innerEndPoint);
      if (net === undefined || closing === undefined || closing !== points + net)
        throw new PlayerError("结算净额与桌上筹码变化不符", "accounting", frame.id);
      const input = [24, 26, 27, 28, 30].includes(run.roomType)
        ? undefined
        : value(self.xiaZhuData ?? self.multipleAnte);
      if (!report.settle(group, inning, { net, stake: input, actions, tablePoints: closing }))
        continue;
      release(input ?? points);
      points = closing;
      completed++;
      if (
        completed >= run.rounds ||
        run.stopped() ||
        points <= 0 ||
        points > remaining(run) ||
        points > run.limits.maxSingle ||
        points < Number(panel.carryMin)
      )
        break;
      release = reserve(run, points);
      end = deadline();
      continue;
    }
    const candidate = react(frame);
    for (const action of candidate) report.action(group, action.label, "offered");
    const select = (choices: Action[]) => {
      const preferred = choices.filter(
        (a) => a.preferred ?? ["HU", "CALL", "FOLLOW", "PASS", "DISCARD"].includes(a.label),
      );
      return pick(preferred.length && rng() < 0.7 ? preferred : choices, rng);
    };
    const action = select(candidate);
    if (!action) continue;
    const wait = 400 + Math.floor(rng() * 1100);
    if (Date.now() - frame.at > 2500) continue;
    await sleep(wait);
    state.msgid = action.id;
    wire.send(action.id, action.body);
    report.action(group, action.label, "sent");
    report.event("action-sent", { ...group, inning, msgid: action.id, action: action.label });
    actions++;
  }
  state.stage = "stand-and-carry-out";
  if (!alreadyStood) {
    wire.send(SEND.SEND_STANDUP);
    await wire.next(cursor, isStand, Math.min(run.timeout, 60000), PUSH.USER_STANDUP_ROOM);
  }
  ledger.carryOut += points;
  ledger.tablePoints = 0;
  report.event("stood-up", { ...group, rounds: completed, expectedCarryOut: points });
  wire.send(SEND.SEND_LEVEL_OUT);
  return completed;
}
