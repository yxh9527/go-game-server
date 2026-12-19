import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { PUSH, SEND } from "../../../game-server/src/messages";
import { winningAreas as baccaratAreas } from "../../../game-server/src/games/baccarat/rules";
import { winningAreas as dragonTigerAreas } from "../../../game-server/src/games/dragon-tiger/rules";
import { object } from "../player-smoke";
import { remaining, reserve, type RoomRun } from "./context";
import { pick, PlayerError, rows, value } from "./wire";

type Point = { areaId: number; minimum: number; covered: number };

export function planBets(
  points: Point[],
  budget: number,
  single: number,
  roomType: number,
  rng: () => number,
) {
  const arcade = [53, 54, 55, 56, 57].includes(roomType);
  const factor = roomType === 52 ? 10 : 1;
  const alternatives = points
    .map((point) => ({ ...point, rank: rng() }))
    .sort((a, b) => a.covered - b.covered || a.rank - b.rank);
  const bets: { areaId: number; total: number }[] = [];
  const skipped: number[] = [];
  const desired = arcade ? 2 + Math.floor(rng() * 2) : 1 + Math.floor(rng() * 3);
  if (arcade) {
    const normal = alternatives.find(
      (a) => a.areaId <= 15 && a.minimum <= Math.min(single, budget),
    );
    const reverse = alternatives.find(
      (a) => a.areaId > 15 && a.minimum <= Math.min(single, budget - (normal?.minimum ?? 0)),
    );
    if (normal && reverse)
      for (const a of [normal, reverse]) {
        bets.push({ areaId: a.areaId, total: a.minimum });
        budget -= a.minimum;
      }
  }
  for (const area of alternatives) {
    if (bets.some((bet) => bet.areaId === area.areaId)) continue;
    if (
      roomType === 60 &&
      bets.some(
        (bet) =>
          (bet.areaId <= 3 && bet.areaId + 3 === area.areaId) ||
          (area.areaId <= 3 && area.areaId + 3 === bet.areaId),
      )
    )
      continue;
    if (bets.length >= desired) break;
    const max = Math.min(Math.floor(budget / factor), single);
    if (area.minimum > max) {
      skipped.push(area.areaId);
      continue;
    }
    const amount = Math.min(max, area.minimum * (1 + Math.floor(rng() * 2)));
    bets.push({ areaId: area.areaId, total: amount });
    budget -= amount * factor;
  }
  return { bets, skipped };
}

export async function playHundred(run: RoomRun, minimum: number) {
  const { wire, group, rng, report, state, roomType } = run;
  const target = { roomType, roomId: group.roomId };
  const matches = (body: unknown) =>
    Number(object(body).roomId) === group.roomId && Number(object(body).roomType) === roomType;
  state.stage = "hundred-enter";
  const entryFrame = await wire.request(SEND.ENTER, target, PUSH.ENTER_RESPONSE, matches);
  let entry = object(entryFrame.body),
    cursor = entryFrame.seq - 1;
  // 百人麻将目录 0 / 1 是同一玩法，客户端仍可能收到另一种编码。
  const mode = Number(entry.playMode ?? 0);
  if (
    (mode !== group.playMode &&
      !(roomType === 62 && [0, 1].includes(mode) && [0, 1].includes(group.playMode))) ||
    (object(entry.hundredParams).gameRoomConfigId !== undefined &&
      Number(object(entry.hundredParams).gameRoomConfigId) !== group.config)
  )
    throw new PlayerError("百人进房回执与选定场次不一致", "protocol", PUSH.ENTER_RESPONSE);
  let balance = value(entry.points) ?? run.wallet;
  if (balance !== run.wallet)
    throw new PlayerError("大厅钱包与百人房余额不同", "accounting", PUSH.ENTER_RESPONSE);
  let lastInning = 0,
    count = 0;
  const factor = roomType === 52 ? 10 : 1;
  const arcade = [53, 54, 55, 56, 57].includes(roomType);
  while (count < run.rounds && !run.stopped()) {
    state.stage = "hundred-betting-window";
    const open = await wire.next(
      cursor,
      (frame) => {
        if (
          ![PUSH.ENTER_RESPONSE, PUSH.GAME_STATE, PUSH.MB_SNC_ROOM_STATE].includes(
            frame.id as never,
          ) ||
          !matches(frame.body)
        )
          return false;
        const body = object(frame.body);
        return (
          body.state === 2 &&
          Number(body.inning) > lastInning &&
          Number(body.countDown) - (Date.now() - frame.at) > 3000
        );
      },
      run.timeout,
      PUSH.GAME_STATE,
    );
    const body = object(open.body);
    if (open.id === PUSH.ENTER_RESPONSE) entry = body;
    lastInning = Number(body.inning);
    state.inning = lastInning;
    if (Object.keys(object(entry.ownBets)).length)
      throw new PlayerError("入房时有未结下注，需核对原局", "blocked");
    const announced = object(body.areaOdds ?? entry.areaOdds);
    const alternatives = Object.entries(announced).flatMap(([id, raw]) => {
      const areaId = Number(id),
        item = object(raw);
      const odds =
        typeof raw === "number"
          ? raw
          : Number(
              item.odds ?? (Array.isArray(item.oddsList) ? Number(item.oddsList[0]) / 100 : NaN),
            );
      if (!Number.isSafeInteger(areaId) || areaId < 1 || !Number.isFinite(odds)) return [];
      if (odds <= 0) {
        report.area(group, areaId, "closed");
        return [];
      }
      const covered = report.area(group, areaId, "offered").settled;
      // The native turntable limits constrain the cumulative stake per area.
      const minimumForPoint = arcade && odds < 0.01 ? 1000 : arcade && odds < 0.1 ? 100 : 0;
      return [{ areaId, minimum: Math.max(minimumForPoint, minimum), covered }];
    });
    if (!alternatives.length) throw new PlayerError("下注窗口未公布可下注点位", "protocol");
    const maxBet = value(object(entry.hundredParams).maxBet) ?? run.limits.maxSingle;
    const { bets, skipped } = planBets(
      alternatives,
      Math.min(remaining(run), balance),
      Math.min(run.limits.maxSingle, maxBet),
      roomType,
      rng,
    );
    for (const id of skipped) report.area(group, id, "skipped");
    if (!bets.length) throw new PlayerError("点位最低注额超过余额或本轮预算", "blocked");
    await sleep(400 + Math.floor(rng() * 800));
    if (run.stopped()) break;
    if (Date.now() - open.at >= Number(body.countDown) - 1500) {
      cursor = open.seq;
      continue;
    }
    state.stage = "hundred-bet";
    state.msgid = SEND.BET;
    const cost = bets.reduce((sum, bet) => sum + bet.total * factor, 0);
    const release = reserve(run, cost);
    const marker = wire.cursor();
    report.event("bets-sent", { ...group, inning: lastInning, bets, exposure: cost });
    for (const bet of bets) report.area(group, bet.areaId, "sent");
    const ack = object(
      (await wire.request(SEND.BET, { ...target, params: bets }, PUSH.BET_RESPONSE, matches)).body,
    );
    if (ack.code !== 0) {
      release(0);
      throw new PlayerError("百人桌下注拒绝", "rejected", PUSH.BET_RESPONSE, value(ack.code));
    }
    const accepted = rows(ack.myBets ?? ack.myTotalBets);
    if (
      !bets.every((bet) =>
        accepted.some((row) => row.areaId === bet.areaId && row.total === bet.total),
      ) ||
      ack.points !== balance - cost
    )
      throw new PlayerError("下注回执与送出金额不一致", "accounting", PUSH.BET_RESPONSE);
    for (const bet of bets) report.area(group, bet.areaId, "accepted");
    state.stage = "hundred-settlement";
    const msg = await wire.next(
      marker,
      (frame) => {
        const result = object(frame.body);
        return (
          matches(result) &&
          [PUSH.SHOWDOWN_POKERS, PUSH.MB_ROOM_BET_SETTLE].includes(frame.id as never) &&
          (result.inning === undefined || Number(result.inning) === lastInning) &&
          bets.every((bet) => Object.hasOwn(object(result.areaWinningScores), bet.areaId))
        );
      },
      run.timeout,
      PUSH.MB_ROOM_BET_SETTLE,
    );
    const result = object(msg.body),
      areas = result.winningAreas;
    const publicFrame = wire.buffered(marker, (frame) => {
      const reveal = object(frame.body);
      return (
        frame.seq < msg.seq &&
        frame.id === PUSH.SHOWDOWN_POKERS &&
        matches(reveal) &&
        (reveal.inning === undefined || Number(reveal.inning) === lastInning) &&
        !Object.keys(object(reveal.areaWinningScores)).length
      );
    });
    if (publicFrame) {
      const reveal = object(publicFrame.body);
      if (
        !Array.isArray(reveal.winningAreas) ||
        !Array.isArray(areas) ||
        reveal.winningAreas.toSorted().join() !== areas.toSorted().join() ||
        !isDeepStrictEqual(reveal.showdownPokers, result.showdownPokers) ||
        ["outerValue", "innerValue"].some((key) => reveal[key] !== result[key])
      )
        throw new PlayerError("公开开奖与个人结算结果不一致", "accounting", msg.id);
    }
    let expectedAreas: number[] | undefined;
    const hand = object(result.showdownPokers);
    if (roomType === 58 && Array.isArray(hand.other) && Array.isArray(hand.banker))
      expectedAreas = baccaratAreas(hand.other, hand.banker).areas;
    if (roomType === 59 && Array.isArray(hand.dragon) && Array.isArray(hand.tiger))
      expectedAreas = dragonTigerAreas(hand.dragon[0], hand.tiger[0], group.playMode).areas;
    if (
      expectedAreas &&
      (!Array.isArray(areas) || expectedAreas.toSorted().join() !== areas.toSorted().join())
    )
      throw new PlayerError("开牌与赢区不一致", "accounting", msg.id);
    if (
      arcade &&
      (!Array.isArray(areas) ||
        Array.from({ length: 15 }, (_, i) => i + 1).some(
          (id) => areas.includes(id) === areas.includes(id + 15),
        ))
    )
      throw new PlayerError("普通区与反波胆区的赢区不互补", "accounting", msg.id);
    const net = value(result.realScore),
      wallet = value(result.points);
    const scores = object(result.areaWinningScores);
    if (
      net === undefined ||
      wallet === undefined ||
      balance + net !== wallet ||
      bets.some((bet) => value(scores[bet.areaId]) === undefined) ||
      bets.reduce((sum, bet) => sum + Number(scores[bet.areaId]), 0) !== net
    )
      throw new PlayerError("个人结算、各区净额或余额不一致", "accounting", msg.id);
    if (report.settle(group, lastInning, { net, stake: cost, wallet, actions: 1 })) {
      for (const bet of bets) report.area(group, bet.areaId, "settled");
      release(cost);
      count++;
      balance = wallet;
    }
    cursor = msg.seq;
  }
  wire.send(SEND.EXIT, target);
  return count;
}

export async function playScratch(run: RoomRun) {
  const { wire, group, state, report, rng, roomType } = run;
  const kind = roomType === 61 ? "ggl1" : "ggl2";
  let count = 0;
  while (count < run.rounds && !run.stopped()) {
    state.stage = "scratch-state";
    const info = object((await wire.request(SEND.GGL_STATE, { kind }, PUSH.GGL_STATE)).body);
    if (info.code !== 0 || !Array.isArray(info.pendingTickets) || info.pendingTickets.length)
      throw new PlayerError("刮刮乐状态不可用或已有待刮票，需人工核对", "blocked", PUSH.GGL_STATE);
    const wallet = value(info.walletAmount);
    if (wallet === undefined) throw new PlayerError("缺少刮刮乐余额", "protocol");
    const denominations = Array.isArray(info.denominations) ? info.denominations : [];
    const faceValue = pick(
      denominations.filter(
        (v) =>
          Number.isSafeInteger(v) &&
          v > 0 &&
          v <= Math.min(wallet, run.limits.maxSingle, remaining(run)),
      ),
      rng,
    );
    if (!faceValue) throw new PlayerError("没有预算内可购买的面额", "blocked");
    state.stage = "scratch-search";
    const search = object(
      (
        await wire.request(
          SEND.GGL_SEARCH,
          {
            kind,
            searchType: "SINGLE_TICKET",
            bookTail: String(Math.floor(rng() * 1000)).padStart(3, "0"),
            ticketTail: String(1 + Math.floor(rng() * 20)).padStart(2, "0"),
          },
          PUSH.GGL_SEARCH_RESULT,
        )
      ).body,
    );
    const serial = Array.isArray(search.matchedSerials) ? search.matchedSerials[0] : undefined;
    if (search.code !== 0 || typeof serial !== "string")
      throw new PlayerError("未返回可购买的单张票号", "rejected", PUSH.GGL_SEARCH_RESULT);
    if (run.stopped()) break;
    const release = reserve(run, faceValue);
    state.stage = "scratch-buy";
    report.event("scratch-buy-sent", { ...group, faceValue });
    const purchase = object(
      (
        await wire.request(
          SEND.GGL_PURCHASE,
          { kind, faceValue, purchaseMode: "RANDOM_SINGLE", serialFulls: [serial] },
          PUSH.GGL_PURCHASE_RESULT,
        )
      ).body,
    );
    if (
      purchase.code !== 0 ||
      !rows(purchase.newTickets).some(
        (ticket) => ticket.serialFull === serial && ticket.faceValue === faceValue,
      )
    )
      throw new PlayerError(
        "购票回执未确认本次票据",
        "rejected",
        PUSH.GGL_PURCHASE_RESULT,
        value(purchase.code),
      );
    report.event("scratch-buy-confirmed", { ...group, faceValue, serial });
    const pending = object((await wire.request(SEND.GGL_STATE, { kind }, PUSH.GGL_STATE)).body);
    if (
      pending.code !== 0 ||
      pending.walletAmount !== wallet - faceValue ||
      !rows(pending.pendingTickets).some(
        (ticket) => ticket.serialFull === serial && ticket.faceValue === faceValue,
      )
    )
      throw new PlayerError("购票后待刮所有权或钱包扣款不符", "accounting", PUSH.GGL_STATE);
    await sleep(400 + Math.floor(rng() * 900));
    state.stage = "scratch-reveal";
    const reveal = object(
      (
        await wire.request(
          SEND.GGL_BUY,
          { kind, faceValue, revealMode: "SPECIFIED", serialFull: serial },
          PUSH.GGL_RESULT,
        )
      ).body,
    );
    const prize = value(reveal.winAmount),
      balance = value(reveal.walletAmount);
    const winnerCount = Array.isArray(reveal.huMask)
      ? reveal.huMask.filter((symbol) => symbol === 1).length
      : -1;
    const prizeMultipliers = Array.isArray(info.winMultipliers) ? info.winMultipliers : [];
    if (
      reveal.code !== 0 ||
      reveal.serialFull !== serial ||
      reveal.faceValue !== faceValue ||
      prize === undefined ||
      prize < 0 ||
      !Array.isArray(reveal.huMask) ||
      reveal.huMask.length !== 20 ||
      reveal.huCount !== winnerCount ||
      prize !== (winnerCount === 0 ? 0 : faceValue * Number(prizeMultipliers[winnerCount - 1])) ||
      balance === undefined ||
      balance !== wallet - faceValue + prize
    )
      throw new PlayerError(
        "票面、派彩或余额未确认",
        "accounting",
        PUSH.GGL_RESULT,
        value(reveal.code),
      );
    report.settle(group, serial, {
      net: prize - faceValue,
      stake: faceValue,
      wallet: balance,
      actions: 2,
    });
    release(faceValue);
    count++;
  }
  wire.send(SEND.SEND_LEVEL_OUT, { roomId: group.roomId });
  return count;
}
