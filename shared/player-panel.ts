import type {
  PanelAction,
  PanelStatisticsPlayer,
  PanelStatisticsRecord,
  PanelStatistics,
  PanelStatisticsOptions,
  PanelBehaviorTotals,
  PanelBetRates,
  PanelHandRecord,
  PokerPanelRow,
  PersistedPanelRecord,
  PlayerNote,
  NotePayload,
  PanelMetric,
  NoteProjection,
} from "./types";
import {
  zjhRecordActions,
  blackjackRecordActions,
  seatChoiceRecordActions,
  arrangementRecordActions,
  mahjongRecordActions,
} from "./native-player-actions";
const DAY = 86400000,
  OFFSET = 8 * 3600000;
const raises = new Set([3, 4, 5, 8, 9, 12, 13, 14, 15]);
const isRaise = (a: PanelAction): boolean =>
  Number(a.operate ?? a.operationType) === 9
    ? a.isRaise === true
    : raises.has(Number(a.operate ?? a.operationType));
export const parseList = (value: unknown): unknown[] => {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {}
  }
  return [];
};
// Existing settlement schemas own these element fields; this adapter does
// not treat list parsing alone as validation of external JSON.
const playersIn = (value: unknown): PanelStatisticsPlayer[] =>
  parseList(value) as PanelStatisticsPlayer[];
export function playerPanelWindows(now = Date.now()) {
  const today = Math.floor((now + OFFSET) / DAY) * DAY - OFFSET,
    weekday = new Date(today + OFFSET).getUTCDay();
  return { today, week: today - ((weekday + 6) % 7) * DAY, sevenDays: today - 6 * DAY, now };
}
const percent = (n: number, total: number): number =>
  total ? Math.round((n / total) * 10000) / 100 : 0;
const actionsFor = (record: PanelStatisticsRecord, uid: unknown) =>
  playersIn(record.players).find((p) => Number(p.uid) === Number(uid))?.operateList;
function rates(
  records: readonly PanelStatisticsRecord[],
  uid: unknown,
): { voluntary: PanelMetric; raised: PanelMetric } {
  let voluntary = 0,
    raised = 0,
    known = 0;
  for (const record of records) {
    const actions = actionsFor(record, uid);
    if (
      !Array.isArray(actions) ||
      actions.some(
        (a) => Number(a.operate ?? a.operationType) === 9 && typeof a.isRaise !== "boolean",
      )
    )
      continue;
    known++;
    const pre = actions.filter((a) => Number(a.gameState) === 4),
      paid = pre.filter((a) => Number(a.bet ?? a.currentBetScore) > 0);
    if (
      paid.some(
        (a) =>
          Number(a.operate ?? a.operationType) === 7 ||
          raises.has(Number(a.operate ?? a.operationType)),
      )
    )
      voluntary++;
    if (paid.some(isRaise)) raised++;
  }
  return {
    voluntary: known === records.length ? percent(voluntary, known) : "--",
    raised: known === records.length ? percent(raised, known) : "--",
  };
}
function betRates(records: readonly PanelStatisticsRecord[], uid: unknown): PanelBetRates {
  let three = 0,
    threeChance = 0,
    four = 0,
    fourChance = 0,
    postThree = 0,
    postChance = 0,
    complete = true;
  for (const record of records) {
    if (!Array.isArray(record.events)) {
      complete = false;
      continue;
    }
    const seen = new Set();
    let count = 0;
    for (const action of record.events.filter((a) => Number(a.gameState) === 4)) {
      const op = Number(action.operate ?? action.operationType),
        raise = isRaise(action) && Number(action.bet ?? action.currentBetScore) > 0;
      if (op === 9 && typeof action.isRaise !== "boolean") complete = false;
      if (Number(action.uid) === Number(uid) && [1, 2].includes(count) && !seen.has(count)) {
        seen.add(count);
        if (count === 1) {
          threeChance++;
          if (raise) three++;
        } else {
          fourChance++;
          if (raise) four++;
        }
      }
      if (raise) count++;
    }
    for (const state of [6, 8, 10]) {
      let aggressive = 0,
        seenChance = false;
      for (const action of record.events.filter((a) => Number(a.gameState) === state)) {
        const op = Number(action.operate ?? action.operationType),
          raise = isRaise(action) && Number(action.bet ?? action.currentBetScore) > 0;
        if (op === 9 && typeof action.isRaise !== "boolean") complete = false;
        if (Number(action.uid) === Number(uid) && aggressive === 2 && !seenChance) {
          postChance++;
          if (raise) postThree++;
          seenChance = true;
        }
        if (raise) aggressive++;
      }
    }
  }
  return {
    flip3BetRate: complete ? percent(three, threeChance) : "--",
    flip3BetNum: complete ? three : "--",
    flip4BetRate: complete ? percent(four, fourChance) : "--",
    flip4BetNum: complete ? four : "--",
    postFlop3BetRate: complete ? percent(postThree, postChance) : "--",
    postFlop3BetNum: complete ? postThree : "--",
  };
}
export function playerPanelStatistics(
  records: readonly PanelStatisticsRecord[],
  {
    targetId,
    roomId,
    roomType = 19,
    now = Date.now(),
    complete = true,
  }: PanelStatisticsOptions = {},
): PanelStatistics {
  const windows = playerPanelWindows(now),
    own = records.filter((r) => Number(r.userId) === Number(targetId));
  // Undated legacy room hands still contribute to lifetime behavior, but the
  // existing time comparisons exclude them from calendar-window totals.
  const recent = own.filter(
    (r): r is PanelStatisticsRecord & { endedAt: number } =>
      r.endedAt! >= windows.sevenDays && r.endedAt! <= now,
  );
  function zjhRates(rows: readonly PanelStatisticsRecord[]): {
    voluntary: PanelMetric;
    raised: PanelMetric;
  } {
    const facts = rows.map((row) => zjhRecordActions(row, Number(targetId))),
      known = facts.filter((row) => row.known).length;
    return {
      voluntary:
        known === rows.length
          ? percent(facts.filter((row) => row.voluntary).length, rows.length)
          : "--",
      raised:
        known === rows.length
          ? percent(facts.filter((row) => row.raised).length, rows.length)
          : "--",
    };
  }
  function nativeRates(rows: readonly PanelStatisticsRecord[]): {
    voluntary: PanelMetric;
    raised: PanelMetric;
  } {
    if (Number(roomType) === 25) return zjhRates(rows);
    if (Number(roomType) === 31) {
      const facts = rows.map((row) => blackjackRecordActions(row, Number(targetId)));
      return {
        voluntary: facts.every((row) => row.known)
          ? percent(facts.filter((row) => row.manualBet).length, rows.length)
          : "--",
        raised: "--",
      };
    }
    if ([24, 26, 27, 28, 30, 32].includes(Number(roomType)))
      return { voluntary: "--", raised: "--" };
    return rates(rows, targetId);
  }
  const basic = nativeRates(own),
    table = nativeRates(own.filter((r) => Number(r.roomId) === Number(roomId)));
  const blackjack =
      Number(roomType) === 31
        ? own.map((row) => blackjackRecordActions(row, Number(targetId)))
        : null,
    blackjackStats: PanelBehaviorTotals = {};
  if (complete && blackjack?.every((row) => row.known))
    for (const [key, field, rate] of [
      ["manualBet", "manualBetHands", "manualBetPercent"],
      ["doubled", "doubleHands", "doublePercent"],
      ["split", "splitHands", "splitPercent"],
      ["insuranceBuy", "insuranceBuyHands", "insuranceBuyPercent"],
    ] as const) {
      const count = blackjack.filter((row) => row[key]).length;
      Object.assign(blackjackStats, { [field]: count, [rate]: percent(count, own.length) });
    }
  const choices = [24, 32].includes(Number(roomType))
      ? own.map((row) => seatChoiceRecordActions(row, Number(targetId)))
      : null,
    choiceStats: PanelBehaviorTotals = {};
  if (complete && choices?.every((row) => row.known)) {
    const opportunities = choices.filter((row) => row.betOpportunity).length,
      manual = choices.filter((row) => row.manualBet).length,
      above = choices.filter((row) => row.aboveMinimumBet).length;
    Object.assign(choiceStats, {
      betOpportunityHands: opportunities,
      manualBetHands: manual,
      manualBetPercent: percent(manual, opportunities),
      aboveMinimumBetHands: above,
      aboveMinimumBetPercent: percent(above, opportunities),
    });
    if (Number(roomType) === 24) {
      const grab = choices.filter((row) => row.manualGrab).length,
        positive = choices.filter((row) => row.positiveGrab).length;
      Object.assign(choiceStats, {
        manualGrabHands: grab,
        manualGrabPercent: percent(grab, own.length),
        positiveGrabHands: positive,
        positiveGrabPercent: percent(positive, own.length),
      });
    }
  }
  const arrangements =
      Number(roomType) === 27
        ? own.map((row) => arrangementRecordActions(row, Number(targetId)))
        : null,
    arrangementStats: PanelBehaviorTotals = {};
  if (complete && arrangements?.every((row) => row.known)) {
    const submitted = arrangements.filter((row) => row.clientSubmitted).length,
      extended = arrangements.filter((row) => row.extended).length;
    Object.assign(arrangementStats, {
      clientArrangementHands: submitted,
      clientArrangementPercent: percent(submitted, own.length),
      serverArrangementHands: own.length - submitted,
      serverArrangementPercent: percent(own.length - submitted, own.length),
      extendedArrangementHands: extended,
      extendedArrangementPercent: percent(extended, own.length),
    });
  }
  const discards = [26, 28, 30].includes(Number(roomType))
      ? own.map((row) => mahjongRecordActions(row, Number(targetId)))
      : null,
    discardStats: PanelBehaviorTotals = {};
  if (complete && discards?.every((row) => row.known))
    for (const key of ["clientDiscard", "serverDiscard"] as const) {
      const count = discards.filter((row) => row[key]).length;
      Object.assign(discardStats, {
        [key + "Hands"]: count,
        [key + "Percent"]: percent(count, own.length),
      });
    }
  const peers = new Map<
    number,
    { uid: number; nickName: unknown; records: PanelStatisticsRecord[] }
  >();
  for (const record of recent)
    for (const player of playersIn(record.players)) {
      const uid = Number(player.uid);
      if (uid === Number(targetId) || !uid) continue;
      const data = peers.get(uid) || {
        uid,
        nickName: player.userName || player.name || player.userInfo?.name || String(uid),
        records: [],
      };
      data.records.push(record);
      peers.set(uid, data);
    }
  const tableMateRateList = [...peers.values()]
    .map<PanelBetRates & { uid: number; nickName: unknown; rate: number }>((p) => ({
      uid: p.uid,
      nickName: p.nickName,
      rate: percent(p.records.length, recent.length),
      ...(Number(roomType) === 19
        ? betRates(p.records, targetId)
        : {
            flip3BetRate: "--",
            flip3BetNum: "--",
            flip4BetRate: "--",
            flip4BetNum: "--",
            postFlop3BetRate: "--",
            postFlop3BetNum: "--",
          }),
    }))
    .sort((a, b) => b.rate - a.rate || a.uid - b.uid);
  const sum = (rows: readonly PanelStatisticsRecord[]): number =>
    rows.reduce((n, r) => n + r.net, 0);
  const nativeWins =
    complete && Number(roomType) !== 19 ? own.filter((r) => r.net > 0).length : undefined;
  return {
    totalHands: complete ? own.length : "--",
    flipManualBetPercent: complete ? basic.raised : "--",
    joinPercent: complete ? basic.voluntary : "--",
    tableJoinPercent: complete ? table.voluntary : "--",
    todayScore: sum(recent.filter((r) => r.endedAt >= windows.today)),
    oneWeekScore: sum(recent.filter((r) => r.endedAt >= windows.week)),
    oneWeekHands: recent.length,
    ...(nativeWins !== undefined
      ? { netWinHands: nativeWins, winPercent: percent(nativeWins, own.length) }
      : {}),
    ...blackjackStats,
    ...choiceStats,
    ...arrangementStats,
    ...discardStats,
    tableMateRateList: complete ? tableMateRateList : [],
    userFillingRate:
      complete && Number(roomType) === 19
        ? betRates(own, targetId)
        : { flip3BetRate: "--", flip3BetNum: "--", flip4BetRate: "--", flip4BetNum: "--" },
  };
}

export function publicPlayerHand(
  record: PanelHandRecord & { roomType: number },
  viewerId: unknown,
  holeCount: number,
  boardCount: number,
): PokerPanelRow {
  const { roomType } = record;
  const players = playersIn(record.players).map((p) => ({
    uid: Number(p.uid),
    userName: p.userName || p.name || p.userInfo?.name || String(p.uid),
    userIcon: p.userIcon || p.icon || p.userInfo?.icon || "",
    score: p.score,
    isWin: Boolean(p.isWin),
    handPais: (
      (Number(p.uid) === Number(viewerId)
        ? p.handPais || p.showCards || []
        : p.showCards || Array(holeCount).fill(-1)) as unknown[]
    ).slice(0, holeCount),
    showCards: ((p.showCards || Array(holeCount).fill(-1)) as unknown[]).slice(0, holeCount),
  }));
  const own = players.find((p) => p.uid === Number(record.userId)),
    winner = players
      .filter((p) => Number(p.score) > 0 || (Number(p.score) === 0 && p.isWin === true))
      .sort((a, b) => b.score! - a.score!)[0];
  return {
    gameRoomId: record.roomId,
    currInning: record.inning,
    currentInningNum: record.inning,
    endTime: record.endedAt,
    innerEndTime: record.endedAt,
    roomType,
    playMode: record.playMode || 0,
    ownScore: record.net,
    ownCards: own?.handPais || [],
    winCards: winner?.handPais || [],
    winScore: winner?.score || 0,
    commonCards: (record.commonCards || []).slice(0, boardCount),
    winName: winner?.userName || "",
    firstGameList: players,
    effectiveBet: record.effectiveBet || 0,
  };
}

export function playerPanelPersistedRecords(
  records: readonly PanelStatisticsRecord[],
): PersistedPanelRecord[] {
  const supported = new Set([19, 24, 25, 26, 27, 28, 30, 31, 32]);
  return records
    .filter(
      (r) =>
        !r.replayOnly &&
        supported.has(Number(r.roomType)) &&
        Number.isSafeInteger(Number(r.userId)) &&
        Number(r.userId) > 0 &&
        Number(r.userId) < 90000000,
    )
    .map<PersistedPanelRecord>((r) => {
      if (Number(r.roomType) !== 19) {
        const actions = zjhRecordActions(r, Number(r.userId)),
          blackjack = blackjackRecordActions(r, Number(r.userId)),
          choices = seatChoiceRecordActions(r, Number(r.userId)),
          arrangement = arrangementRecordActions(r, Number(r.userId)),
          discards = mahjongRecordActions(r, Number(r.userId));
        return {
          id: r.id,
          agentId: r.agentId,
          userId: r.userId,
          currency: r.currency,
          roomType: Number(r.roomType),
          roomId: r.roomId,
          inning: r.inning,
          endedAt: r.endedAt,
          net: r.net,
          effectiveBet: r.effectiveBet || 0,
          playMode: r.playMode || 0,
          players: [],
          raised: actions.raised,
          voluntary: choices.known
            ? choices.manualBet
            : blackjack.known
              ? blackjack.manualBet
              : actions.voluntary,
          countersKnown:
            actions.known ||
            blackjack.known ||
            choices.known ||
            arrangement.known ||
            discards.known,
          ...(discards.known
            ? {
                behaviorVersion: 5,
                mahjongDiscards: {
                  clientDiscard: discards.clientDiscard,
                  serverDiscard: discards.serverDiscard,
                },
              }
            : arrangement.known
              ? {
                  behaviorVersion: 4,
                  arrangementChoices: {
                    clientSubmitted: arrangement.clientSubmitted,
                    extended: arrangement.extended,
                  },
                }
              : choices.known
                ? {
                    behaviorVersion: 3,
                    seatChoices: {
                      betOpportunity: choices.betOpportunity,
                      manualBet: choices.manualBet,
                      aboveMinimumBet: choices.aboveMinimumBet,
                      manualGrab: choices.manualGrab,
                      positiveGrab: choices.positiveGrab,
                    },
                  }
                : blackjack.known
                  ? {
                      behaviorVersion: 2,
                      blackjackActions: {
                        manualBet: blackjack.manualBet,
                        doubled: blackjack.doubled,
                        split: blackjack.split,
                        insuranceBuy: blackjack.insuranceBuy,
                      },
                    }
                  : actions.known
                    ? { behaviorVersion: 1 }
                    : {}),
        };
      }
      const personal = r.detail?.personalPlayer;
      const players = playersIn(personal ? [personal] : r.detail?.firstGameList).map((p) => ({
        uid: Number(p.uid),
        userName: p.userName || p.name || p.userInfo?.name || String(p.uid),
        userIcon: p.userIcon || p.icon || p.userInfo?.icon || "",
        score: Number(p.score) || 0,
        isWin: Boolean(p.isWin),
        handPais: parseList(p.handPais).slice(0, 2),
        showCards: parseList(p.showCards).slice(0, 2),
        operateList: Array.isArray(p.operateList)
          ? p.operateList.map((a) => ({
              uid: Number(p.uid),
              gameState: Number(a.gameState),
              operate: Number(a.operate ?? a.operationType),
              bet: Number(a.bet ?? a.currentBetScore) || 0,
              ...(typeof a.isRaise === "boolean" ? { isRaise: a.isRaise } : {}),
              ...(Number.isInteger(a.replayOrder) ? { replayOrder: a.replayOrder } : {}),
            }))
          : undefined,
      }));
      const own = players.find((p) => p.uid === Number(r.userId)),
        pre = (own?.operateList || []).filter((a) => a.gameState === 4 && a.bet > 0);
      const events = players
        .flatMap((p) => p.operateList || [])
        .filter((a) => Number.isInteger(a.replayOrder))
        .sort((a, b) => a.replayOrder! - b.replayOrder!);
      return {
        id: r.id,
        agentId: r.agentId,
        userId: r.userId,
        currency: r.currency,
        roomType: 19,
        roomId: r.roomId,
        inning: r.inning,
        endedAt: r.endedAt,
        net: r.net,
        effectiveBet: r.effectiveBet || 0,
        playMode: r.playMode || 0,
        players,
        commonCards: parseList(r.detail?.commonCards),
        events: events.length ? events : undefined,
        countersKnown:
          Array.isArray(own?.operateList) &&
          !pre.some((a) => a.operate === 9 && typeof a.isRaise !== "boolean"),
        raised: pre.some(isRaise),
        voluntary: pre.some((a) => a.operate === 7 || raises.has(a.operate)),
      };
    });
}

export function projectPlayerNotes<T>(
  payload: T,
  notes: ReadonlyMap<number, PlayerNote> | undefined,
): NoteProjection<T> {
  if (!notes?.size || !payload || typeof payload !== "object") return payload as NoteProjection<T>;
  if (Array.isArray(payload))
    return payload.map((row: unknown) => projectPlayerNotes(row, notes)) as NoteProjection<T>;
  const source = payload as NotePayload;
  let result = source;
  const note = notes.get(Number(source.userInfo?.uid ?? source.uid));
  if (note) {
    result = {
      ...source,
      remarkName: note.remarkName,
      remarkMessage: note.remarkMessage,
      mark: note.mark,
    };
    if (source.userInfo) result.userInfo = { ...source.userInfo, ...note };
    if (note.remarkName && Object.hasOwn(source, "userName")) result.userName = note.remarkName;
  }
  for (const field of ["memberList", "OBmemberList", "obMemberList", "userList"] as const)
    if (Array.isArray(source[field])) {
      if (result === source) result = { ...source };
      result[field] = source[field]!.map((row: unknown) => projectPlayerNotes(row, notes));
    }
  // Projection preserves the protocol shape, adding only the existing note fields.
  return result as NoteProjection<T>;
}
