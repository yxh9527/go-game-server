import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import {
  SlotRpcError,
  type SlotBet,
  type SlotIdentity,
  type SlotRecord,
  type SlotUser,
} from "../../slots/src/rpc/types";

interface DemoSession {
  user: SlotUser;
  expires: number;
  reserved?: { roundId: string; cents: number; debit: number };
  receipts: Map<string, { cents: number } | false>;
  rounds: SlotRecord[];
}

const lifetime = 3600_000;

/** 单进程试玩钱包。写入不跨 await，预占与派彩和历史在同一临界区内完成。 */
export class DemoWallet {
  private readonly sessions = new Map<string, DemoSession>();
  private readonly players = new Map<number, DemoSession>();
  private sequence = 0;
  private pool: number;

  constructor(pool = 100_000_000_000) {
    this.pool = pool;
  }

  /** 按游戏开立或续用试玩会话；相同令牌不能跨游戏复用。 */
  open(gameId: number = 48, token?: string) {
    const now = Date.now();
    for (const [key, session] of this.sessions) {
      if (session.expires > now || session.reserved) continue;
      this.sessions.delete(key);
      this.players.delete(session.user.userId);
    }
    if (token) {
      const session = this.sessions.get(token);
      if (session && session.user.gameId === gameId && session.expires > now) {
        session.expires = now + lifetime;
        return { atk: token, balance: session.user.cents / 100 };
      }
      return;
    }
    const atk = randomUUID();
    const userId = ++this.sequence;
    const user = {
      userId,
      agentId: 1,
      currencyType: "PGC",
      gameId,
      cents: 10_000_000,
      account: `demo-${userId}`,
    };
    const session: DemoSession = { user, expires: now + lifetime, receipts: new Map(), rounds: [] };
    this.sessions.set(atk, session);
    this.players.set(userId, session);
    return { atk, balance: user.cents / 100 };
  }

  session(token: string) {
    const session = this.sessions.get(token);
    if (!session || session.expires <= Date.now()) return;
    session.expires = Date.now() + lifetime;
    return session.user;
  }

  player({ userId, agentId, currencyType, gameId }: SlotIdentity) {
    const session = this.players.get(userId);
    if (
      !session ||
      session.user.agentId !== agentId ||
      session.user.gameId !== gameId ||
      session.user.currencyType !== currencyType
    )
      throw new SlotRpcError("INVALID_SESSION");
    return session;
  }

  apply(bet: SlotBet): { cents: number } | false {
    const session = this.player(bet);
    const { roundId, phase, debit, payout, reserve, refund, complete } = bet;
    const key = `${roundId}:${phase}`;
    const receipt = session.receipts.get(key);
    if (receipt !== undefined) return receipt;
    if (![debit, payout, reserve, refund].every((n) => Number.isSafeInteger(n) && n >= 0) || !debit)
      throw new Error("INVALID_SLOT_AMOUNT");
    if (phase === "paid") {
      if (session.reserved || refund || (complete && reserve))
        throw new Error("INVALID_SLOT_RESERVATION");
      if (session.user.cents < debit) throw new SlotRpcError("INSUFFICIENT_BALANCE");
      if (this.pool + debit < payout + reserve) {
        session.receipts.set(key, false);
        return false;
      }
      this.pool += debit - payout - reserve;
      session.user.cents -= debit;
      if (!complete) session.reserved = { roundId, cents: reserve, debit };
    } else {
      const held = session.reserved;
      if (
        !held ||
        held.roundId !== roundId ||
        held.debit !== debit ||
        held.cents !== payout + refund ||
        !complete ||
        reserve
      )
        throw new Error("INVALID_SLOT_SETTLEMENT");
      this.pool += refund;
      delete session.reserved;
    }
    session.user.cents += payout;
    if (complete) {
      session.rounds.unshift(bet.record);
      if (session.rounds.length > 50) session.rounds.pop();
    }
    const result = { cents: session.user.cents };
    session.receipts.set(key, result);
    return result;
  }
}

export const demoWallet = new DemoWallet();

/** 只接受当前游戏 cookie 中的会话；新会话写入 slot<gameId>，不同游戏互不影响。 */
export function openSession(req: Request, res: Response, gameId: number, expected?: string) {
  const cookie = `slot${gameId}`;
  const token = req.headers.cookie?.match(
    new RegExp(`(?:^|;\\s*)${cookie}=([\\da-f-]{36})(?:;|$)`),
  )?.[1];
  if (expected !== undefined && token !== expected) return;
  const current = token && demoWallet.open(gameId, token);
  if (current || expected !== undefined) return current || undefined;
  const session = demoWallet.open(gameId)!;
  res.cookie(cookie, session.atk, { httpOnly: true, sameSite: "strict" });
  return session;
}
