export type RandomInt = (exclusiveMax: number) => number;

export class SpinError extends Error {
  constructor(code: string) {
    super(code);
    this.name = "SpinError";
  }
}

/** 单把纯计算，金额一律为分。候选盘面只有资金确认后才能下发。 */
export abstract class BaseLogic<Request extends { id: string }, State extends { sid: string }> {
  protected abstract stake(request: Request, previous: State): number;
  protected abstract resolve(
    request: Request,
    previous: State,
    sid: string,
    balanceAfterDebit: number,
    random: RandomInt,
  ): { state: State; payout: number };

  /** 校验前驱和档位，返回本把成本与可复现的开奖动作。 */
  accept(request: Request, previous: State) {
    if (request.id !== previous.sid) throw new SpinError("STALE_SPIN");
    const debit = this.stake(request, previous);
    return {
      debit,
      draw: (sid: string, balanceAfterDebit: number, random: RandomInt) =>
        this.resolve(request, previous, sid, balanceAfterDebit, random),
    };
  }
}
