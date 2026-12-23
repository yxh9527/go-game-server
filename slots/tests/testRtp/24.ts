import assert from "node:assert/strict";
import { Logic } from "../../src/games/www_24/logic";

const rounds = Number(process.argv[2] ?? 10000);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0 && rounds <= 1_000_000);
const logic = new Logic();
for (const bn of [1, 2, 3]) {
  let reference: number | undefined;
  for (const [cs, ml] of [[0.03, 1], [0.5, 1], [0.9, 10]]) {
    let seed = 24001, stake = 0, win = 0;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    let state = logic.gameInfo(0);
    for (let i = 1; i <= rounds; i++) {
      const paid = logic.accept({ id: state.sid, cs, ml, bn }, state);
      const spin = paid.draw(String(i), 0, random);
      stake += paid.debit;
      win += spin.payout;
      state = spin.state;
    }
    const rtp = win / stake;
    reference ??= rtp;
    assert.equal(rtp, reference);
    console.log({ bn, cs, ml, rounds, stake: stake / 100, win: win / 100, rtp, target: "未提供" });
  }
}
