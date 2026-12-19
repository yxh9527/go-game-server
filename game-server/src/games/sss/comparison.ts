import type { HandResult } from "./hand";
import type { SssComparison, SssPlayerStats } from "./types";
import { pair, type SssPair } from "./scoring";

interface ComparisonPlayer {
  uid: number;
  openingPoint: number;
  result: HandResult;
}

/** Pure pairwise settlement math; no engine/control imports. */
export function comparison(table: {
  ante: number;
  hand: { players: readonly ComparisonPlayer[] };
}): SssComparison {
  const players = table.hand.players,
    pairs: SssPair<ComparisonPlayer, ComparisonPlayer>[] = [];
  for (let i = 0; i < players.length; i++)
    for (let j = i + 1; j < players.length; j++) pairs.push(pair(players[i], players[j]));
  const homeRunPlayerIds =
    players.length >= 3
      ? players
          .filter((p) =>
            pairs
              .filter((x) => x.a === p || x.b === p)
              .every((x) => (x.a === p ? x.oneScoop : x.twoScoop)),
          )
          .map((p) => p.uid)
      : [];
  const compareResults: SssComparison["compareResults"] = {},
    playerResults: Record<number, HandResult> = {},
    playerStatsMap: Record<number, SssPlayerStats> = {},
    scoreMap: Record<number, number> = {},
    totalWaterMap: Record<number, number> = {};
  for (const p of players) {
    compareResults[p.uid] = {};
    playerResults[p.uid] = structuredClone(p.result);
    playerStatsMap[p.uid] = {
      frontTotalWater: 0,
      middleTotalWater: 0,
      backTotalWater: 0,
      totalWater: 0,
      score: 0,
      hasHomeRun: homeRunPlayerIds.includes(p.uid),
    };
  }
  const scoredPairs = pairs.map((x) => {
    const gun = x.oneScoop || x.twoScoop;
    const home = x.oneScoop
      ? homeRunPlayerIds.includes(x.a.uid)
      : x.twoScoop && homeRunPlayerIds.includes(x.b.uid);
    const multiple = (x.horse ? 2 : 1) * (home ? 4 : gun ? 2 : 1);
    const totalWater = (x.water.reduce((s, n) => s + n, 0) + x.specialWater) * multiple;
    return Object.assign(x, {
      totalWater,
      amount: Math.min(Math.abs(totalWater * table.ante), x.a.openingPoint, x.b.openingPoint),
      debtor: totalWater >= 0 ? x.b : x.a,
    });
  });
  // Allocate each debtor's opening bankroll across pair liabilities, so
  // simultaneous losses cannot spend more than the funded seat owns.
  for (const p of players) {
    const debts = scoredPairs.filter((x) => x.debtor === p && x.amount > 0);
    const total = debts.reduce((s, x) => s + x.amount, 0);
    if (total <= p.openingPoint) continue;
    let left = p.openingPoint;
    debts.forEach((x, i) => {
      x.amount =
        i === debts.length - 1
          ? left
          : Number((BigInt(x.amount) * BigInt(p.openingPoint)) / BigInt(total));
      left -= x.amount;
    });
  }
  const scoopRelations: SssComparison["scoopRelations"] = [],
    specialResults: SssComparison["specialResults"] = [];
  for (const x of scoredPairs) {
    const score = Math.sign(x.totalWater) * x.amount;
    const make = (sign: number) => ({
      player1Score: score * sign,
      player2Score: -score * sign,
      frontWin: x.water[0] * sign > 0,
      middleWin: x.water[1] * sign > 0,
      backWin: x.water[2] * sign > 0,
      frontWater: x.water[0] * sign,
      middleWater: x.water[1] * sign,
      backWater: x.water[2] * sign,
      specialWater: x.specialWater * sign,
      totalWater: x.totalWater * sign,
      hasHorseCard: x.horse,
      player1Scoop: sign > 0 ? x.oneScoop : x.twoScoop,
      player2Scoop: sign > 0 ? x.twoScoop : x.oneScoop,
      isScoop: sign > 0 ? x.oneScoop : x.twoScoop,
      isScooped: sign > 0 ? x.twoScoop : x.oneScoop,
    });
    compareResults[x.a.uid][x.b.uid] = make(1);
    compareResults[x.b.uid][x.a.uid] = make(-1);
    for (const [p, sign] of [
      [x.a, 1],
      [x.b, -1],
    ] as const) {
      const stats = playerStatsMap[p.uid];
      (["frontTotalWater", "middleTotalWater", "backTotalWater"] as const).forEach(
        (k, i) => (stats[k] += x.water[i] * sign),
      );
      stats.totalWater += x.totalWater * sign;
      stats.score += score * sign;
    }
    if (x.oneScoop || x.twoScoop)
      scoopRelations.push([x.oneScoop ? x.a.uid : x.b.uid, x.oneScoop ? x.b.uid : x.a.uid, 0, 0]);
  }
  for (const p of players) {
    scoreMap[p.uid] = playerStatsMap[p.uid].score;
    totalWaterMap[p.uid] = playerStatsMap[p.uid].totalWater;
    playerResults[p.uid].totalWater = totalWaterMap[p.uid];
    if (p.result.hasSpecialType)
      specialResults.push({ playerId: p.uid, specialScore: { ...scoreMap } });
  }
  for (const row of specialResults) row.specialScore = { ...scoreMap };
  for (const row of scoopRelations) {
    row[2] = scoreMap[row[0]];
    row[3] = scoreMap[row[1]];
  }
  return {
    compareResults,
    playerResults,
    playerStatsMap,
    totalWaterMap,
    scoreMap,
    scoopRelations,
    homeRunPlayerIds,
    specialResults,
  };
}
