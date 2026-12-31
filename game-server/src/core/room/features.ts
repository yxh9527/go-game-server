import type {
  RoomStatsTable,
  RoomPerson,
  RoomResult,
  RoomStats,
  RoomFeatureContext,
  RoomFeatureRequestContext,
} from "./types";

import { PUSH, SEND } from "../../messages";
import { publicObserver, userInfoOf } from "./member";
import * as lifecycle from "./lifecycle";
import { recordRoomPlayerHand } from "../history/player-panel-records";
import { seatFundingOf } from "../seat/funding-policy";
import { totalPremium } from "../../../../shared/holdem-insurance";
import { beginPublicRound } from "../../../../shared/public-round";

const number = (value: unknown): number => (Number.isFinite(Number(value)) ? Number(value) : 0);
const holdemPreflopState = 4;
const holdemPaidOperations = new Set([3, 4, 5, 7, 8, 9, 12, 13, 14, 15]);

function holdemVoluntaryPlayers(table: RoomStatsTable): Set<number> | undefined {
  if (Number(table.roomType) !== 19 || !Array.isArray(table.hand?.replayActions)) return;
  const actions = table.hand.replayActions;
  if (
    actions.some(
      (action) =>
        !Number.isSafeInteger(action.uid) ||
        !Number.isSafeInteger(action.operationType) ||
        !Number.isSafeInteger(action.gameState) ||
        !Number.isSafeInteger(action.bet) ||
        Number(action.bet) < 0,
    )
  )
    return;
  return new Set(
    actions
      .filter(
        (action) =>
          action.gameState === holdemPreflopState &&
          action.bet! > 0 &&
          holdemPaidOperations.has(action.operationType!),
      )
      .map((action) => Number(action.uid)),
  );
}

export function initializeRoomStats(table: RoomStatsTable): RoomStats {
  const timed = lifecycle.initializeLifetime(table);
  return (table.roomFeatures ||= {
    players: new Map(),
    startedAt: timed.createdAt,
    totalHands: 0,
    totalStream: 0,
    totalPot: 0,
    settledInning: 0,
  });
}

const state = initializeRoomStats;

function player(table: RoomStatsTable, member: RoomPerson, initialPoint = 0) {
  const data = state(table);
  const uid = Number(member.uid);
  let row = data.players.get(uid);
  if (!row) {
    row = {
      uid,
      totalPoint: number(initialPoint),
      carryOutPoint: 0,
      totalHands: 0,
      winHands: 0,
      totalStream: 0,
      winLostScore: 0,
    };
    data.players.set(uid, row);
  }
  row.userInfo = userInfoOf(member);
  row.userName = row.userInfo.name;
  row.userIcon = row.userInfo.icon;
  return row;
}

export function syncMembers(table: RoomStatsTable): void {
  for (const member of table.members || []) {
    player(
      table,
      member,
      number(member.point) + (table.phase === "playing" ? number(member.totalBet) : 0),
    );
  }
}

export function recordCarryIn(table: RoomStatsTable, member: RoomPerson, amount: unknown): void {
  player(table, member).totalPoint += number(amount);
}

export function recordCarryOut(table: RoomStatsTable, member: RoomPerson, amount: unknown): void {
  player(table, member, number(member.point) + number(member.totalBet)).carryOutPoint +=
    number(amount);
}

export function beginHandStats(table: RoomStatsTable, players: readonly RoomPerson[]): void {
  beginPublicRound(table, Number(table.currentInning));
  syncMembers(table);
  // Keep participant references when somebody leaves before this hand settles.
  // Their committed bets still belong to this hand, even after seat removal.
  table.hand!.statsPlayers = players.slice();
  table.beginSeatFinance?.(table.hand!, players);
}

export function finishHandStats<R extends RoomResult>(
  table: RoomStatsTable,
  results: readonly R[],
  publicResult?: unknown,
): void {
  const data = state(table);
  const inning = number(table.currentInning);
  if (inning <= data.settledInning) return;
  if (seatFundingOf(table) === "carry-net")
    for (const result of results) result.xiaZhuData = Math.abs(Number(result.score));
  table.finishSeatFinance?.(table.hand, results, publicResult);
  table.taxCollected = number(table.taxCollected) +
    results.reduce((sum, row) => sum + number(row.tax ?? row.take), 0);
  const participants =
    table.hand?.statsPlayers || (table.members || []).filter((member) => member.hole?.length);
  // Retain only identities for post-hand admission, not a hand or its cards.
  data.lastParticipants = new Set(participants.map((member) => Number(member.uid)));
  const holdemVoluntary = holdemVoluntaryPlayers(table);
  const byUid = new Map(results.map((result) => [Number(result.uid), result]));
  let stream = 0;
  for (const member of participants) {
    const result = byUid.get(Number(member.uid));
    const row = player(table, member, number(member.openingPoint));
    const bet = result ? number(result.xiaZhuData) : number(member.totalBet);
    row.totalHands += 1;
    if (holdemVoluntary) {
      row.voluntaryKnownHands = number(row.voluntaryKnownHands) + 1;
      row.voluntaryHands =
        number(row.voluntaryHands) + Number(holdemVoluntary.has(Number(member.uid)));
    }
    if (result && number(result.score) > 0) row.winHands = number(row.winHands) + 1;
    row.winLostScore += result ? number(result.score) : -number(member.totalBet);
    row.totalStream = number(row.totalStream) + bet;
    stream += bet;
  }
  data.totalHands += 1;
  data.totalStream += stream;
  data.totalPot += number(table.hand?.pot);
  data.maxPot = Math.max(data.maxPot || 0, number(table.hand?.pot));
  if (Number(table.roomType) === 19)
    data.totalInsurance = number(data.totalInsurance) + totalPremium(results);
  data.insuranceProfit =
    number(data.insuranceProfit) +
    results.reduce((sum, result) => sum + number(result.insuranceProfit), 0);
  data.settledInning = inning;
  recordRoomPlayerHand(table, results, publicResult);
  table.recordUserCenter?.(results, { publicResult });
}

export function observerList(table: RoomStatsTable) {
  const seated = new Set((table.members || []).map((member) => Number(member.uid)));
  const seen = new Set<number>();
  return (table.observers || [])
    .filter((member) => {
      const uid = Number(member.uid);
      if (seated.has(uid) || seen.has(uid)) return false;
      seen.add(uid);
      return true;
    })
    .map((member) => {
      const row = state(table).players.get(Number(member.uid));
      return publicObserver({
        ...member,
        winLostScore: row?.winLostScore || 0,
        totalHands: row?.totalHands || 0,
        winRate: row?.totalHands ? Math.round((number(row.winHands) / row.totalHands) * 100) : 0,
      });
    });
}

function sendRoomFeatures(
  table: RoomStatsTable,
  send: (id: number, payload: unknown) => void,
  includeObservers: boolean,
) {
  // CommonRankUI opens its cached data without a ranking request. Sending
  // observers alone makes SetRankObUser create a partial object with no clock.
  const report = ranking(table);
  send(PUSH.DZPK_PUSH_RANKINGLIST, report);
  if (includeObservers) send(PUSH.DZPK_PUSH_WATCHGAME, report.obMemberList);
  return report;
}

// Games call this after their settlement result. Message ids, payload shape
// and ordering belong here, not in each game's engine.
export function pushRanking(ctx: RoomFeatureContext) {
  return sendRoomFeatures(ctx.table, (id, payload) => ctx.io.broadcast(id, payload), false);
}

export function pushObservers(ctx: RoomFeatureContext) {
  return sendRoomFeatures(ctx.table, (id, payload) => ctx.io.broadcast(id, payload), true);
}

export function ranking(table: RoomStatsTable, now = Date.now()) {
  syncMembers(table);
  const data = state(table);
  const members = new Map((table.members || []).map((member) => [Number(member.uid), member]));
  const userList = [...data.players.values()]
    .map((row) => ({
      ...row,
      userInfo: { ...row.userInfo },
      winRate: row.totalHands ? Math.round((number(row.winHands) / row.totalHands) * 100) : 0,
      onTableFlag: members.has(row.uid) ? 1 : 0,
      point: number(members.get(row.uid)?.point),
    }))
    .sort(
      (a, b) => b.onTableFlag - a.onTableFlag || b.winLostScore - a.winLostScore || a.uid - b.uid,
    );
  return {
    userList,
    obMemberList: observerList(table),
    totalHands: data.totalHands,
    totalStream: data.totalStream,
    totalTakeIn: userList.reduce((sum, row) => sum + row.totalPoint, 0),
    // This client field is activity points, not chips on seats.
    currentActivePoint: number(table.currentActivePoint),
    averagePot: data.totalHands ? Math.round(data.totalPot / data.totalHands) : 0,
    gameTime: lifecycle.ROOM_LIFETIME_SECONDS,
    lastTime: lifecycle.remainingSeconds(table, now),
    taxType: Number(table.roomType) === 101 ? 0 : number(table.roomRules?.taxType ?? table.config?.taxType),
    taxPercent: Number(table.roomType) === 101 ? 0 : number(table.roomRules?.taxPercent ?? table.config?.taxPercent),
    insuranceProfit: number(data.insuranceProfit),
  };
}

export function handleRoomFeature(
  ctx: RoomFeatureRequestContext,
  msgid: number,
  payload?: unknown,
): boolean {
  // The original common ranking button emits DATA_REPORT, not 1144. Refresh
  // its complete cache on this existing event; unrelated reports stay inert.
  const opensRanking =
    msgid === SEND.DATA_REPORT &&
    payload !== null &&
    typeof payload === "object" &&
    "buttonCode" in payload &&
    payload.buttonCode === "realtime_rank_main_btn";
  if (msgid !== SEND.SEND_GAME_RANKING_REQ && !opensRanking) return false;
  sendRoomFeatures(ctx.table, (id, payload) => ctx.send(id, payload), true);
  return true;
}
