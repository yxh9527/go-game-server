import test from "node:test";
import assert from "node:assert/strict";
import {
  createRoundFinance,
  scoreToMoney,
  moneyToScore,
} from "../../../game-server/src/wallet/round-finance.ts";
import { createGameRouteIndex } from "../../../shared/rpc/game-routes.ts";
import type {
  FinanceBet,
  FinanceRequest,
  FinanceRpc,
  FinanceTable,
} from "../../../game-server/src/wallet/round-types.ts";
import type { WalletSession } from "../../../game-server/src/wallet/types.ts";

test("a queued financial wager keeps the amount and area captured before its original queue wait", async () => {
  const requests: FinanceRequest[] = [],
    round = {};
  let balance = 10000,
    release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const common: FinanceRpc = {
    async finance(method, request) {
      assert.equal(method, "bet");
      requests.push(structuredClone(request));
      if (requests.length === 1) await gate;
      return {
        code: 0,
        roundId: request.roundId,
        state: "BETTING",
        betDigest: "digest-" + requests.length,
        items: request.items!.map((item) => {
          balance -= moneyToScore(item.amount);
          return {
            code: 0,
            userId: item.userId,
            betId: item.betId,
            accepted: true,
            currency: scoreToMoney(balance),
          };
        }),
      };
    },
  };
  const routes = createGameRouteIndex([
    { gameType: 1000, roomType: 50, number: 91002, symbol: "typed-round", state: 1, isFrozen: 0 },
  ]);
  const table: FinanceTable = {
    agentId: 7,
    cfg: { game_type: 1000, room_type: 50, finance_level: 1 },
  };
  const session: WalletSession = { userId: 42, agentId: 7, currency: "CNY" };
  const controller = createRoundFinance(common, { routes });
  const first = controller.bet(table, round, session, [{ amount: 100, areaId: "first" }]);
  const input: FinanceBet[] = [{ amount: 200, areaId: "original" }];
  const queued = controller.bet(table, round, session, input);
  input[0].amount = 9999;
  input[0].areaId = "changed";
  try {
    release();
    assert.equal((await first).ok, true);
    assert.equal((await queued).ok, true);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].items![0].amount, "2.00");
    assert.equal(requests[1].items![0].areaId, "original");
    assert.equal(balance, 9700);
  } finally {
    release();
  }
});
