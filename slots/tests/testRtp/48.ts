import assert from "node:assert/strict";
import { Logic } from "../../src/games/sxlm_48/logic";
import { DoubleFortuneBetRequest, type SlotCommonResponse } from "../../src/proto/48";

const rounds = Number(process.argv[2] ?? 10000);
assert.ok(Number.isSafeInteger(rounds) && rounds >= 1 && rounds <= 1_000_000);
// 同一随机序列在不同档位应产生完全相同的归一化回报。
let reference: number | undefined;
for (const [cs, ml] of [
  [0.03, 1],
  [0.3, 2],
  [0.9, 10],
]) {
  let seed = 48001;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  const request = DoubleFortuneBetRequest.create({ cs, ml, pf: 2, wk: "0_C", btt: 2 });
  let state: SlotCommonResponse = (await new Logic()).gameInfo(0);
  let stake = 0,
    win = 0,
    paid = 0,
    spins = 0;
  while (paid < rounds || state.nst !== 1) {
    assert.ok(++spins <= rounds * 100, "free spins did not terminate");
    request.id = state.sid;
    const logic = await new Logic();
    const accepted = logic.accept(request, state);
    if (accepted.debit) paid++;
    stake += accepted.debit;
    const result = accepted.draw(String(spins), 0, random);
    win += result.payout;
    state = result.state;
  }
  const rtp = win / stake;
  reference ??= rtp;
  assert.equal(rtp, reference);
  console.log({ cs, ml, paid, spins, stake: stake / 100, win: win / 100, rtp, target: "未提供" });
}
