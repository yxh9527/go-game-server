import { POOLED_ROOM_TYPES } from "../../../../shared/game-server-routing";
import type { PlayerSession, RoomState } from "../../../../shared/types";
import type { ControlSocket, HandlerRuntime, MessageSession } from "../../types";
import type { GameContext } from "../game-types";
import type { PoolTable } from "../room/types";
import type { AuthorityRuntime, ResolvedWallet } from "../../wallet/types";
import type { SeatFundingGame, SeatFundingMember, SeatFundingTable } from "./types";
import type { createSessionControl } from "../../session-control";
import type { createRoomPool } from "../room/pool";
import { PUSH, SEND } from "../../messages";
import { allowsHumanSeat } from "../robot/policy";
import * as lifecycle from "../room/lifecycle";
import * as features from "../room/features";
import { attachSeat, prepareSeat } from "./admission";
import { seatFundingOf } from "./funding-policy";

type Chair = SeatFundingMember & {
  disconnected?: boolean;
  pendingDeparture?: boolean;
};
type Desk = SeatFundingTable & PoolTable & {
  hand?: {
    participants?: Chair[];
    controlTask?: unknown;
    sideWagers?: Map<number, unknown>;
  } | null;
  casinoBankers?: { entries: { uid: number; removed?: boolean }[] };
  casinoWalletTask?: unknown;
  fairPersistence?: { pending: { size: number } };
};
type Game = SeatFundingGame & {
  canQuickChangeDuringHand?(table: Desk, member: Chair): boolean;
  shouldStandAfterRound(table: Desk, member: Chair): boolean;
  onJoin(ctx: GameContext<RoomState>): void;
  onLoginRoom(ctx: GameContext<RoomState>): void;
};
type Intent = {
  ws: ControlSocket;
  session: MessageSession & PlayerSession & { userId: number };
  table: Desk;
  member?: Chair;
  manual: boolean;
  busy?: boolean;
};
interface Dependencies {
  runtime: HandlerRuntime;
  pool: Pick<ReturnType<typeof createRoomPool>, "prepareIndices" | "quickTarget">;
  sessions: Pick<ReturnType<typeof createSessionControl>, "updateRoom" | "withSession" | "socketState">;
  wallet: ResolvedWallet;
  gameOf(type: number, table: object): unknown;
  ctxOf(ws: ControlSocket, session: PlayerSession, table: RoomState): GameContext<RoomState>;
  send(ws: ControlSocket, id: number, payload?: unknown): unknown;
  sendWalletPoint(ws: ControlSocket, session: PlayerSession): unknown;
}

function supported(table: Desk) {
  return table.kind === "normal" && POOLED_ROOM_TYPES.includes(table.roomType) &&
    !table.mtt && !Number(table.cfg?.private_room) && !table.retired &&
    !lifecycle.isExpired(table);
}
function blocked(table: Desk) {
  return (!table.hand && (table.roomFeatures?.settledInning || 0) > (table.admissionCheckedInning || 0)) ||
    table.roundAdmission || table.partialCarryOut || table.admissionTask ||
    table.casinoWalletTask || table.fairPersistence?.pending.size || table.hand?.controlTask;
}
export function createQuickChange(deps: Dependencies) {
  const { runtime, pool, wallet, sessions, send, ctxOf } = deps;
  const pending = new Map<ControlSocket, Intent>();
  function ready({ table, member, session }: Intent) {
    if (blocked(table)) return false;
    if (!table.hand) return table.phase !== "playing";
    if (!member) return !table.hand.sideWagers?.has(session.userId);
    const game = deps.gameOf(table.roomType, table) as Game;
    return game.canQuickChangeDuringHand?.(table, member) === true;
  }
  function cancel(ws: ControlSocket) {
    const intent = pending.get(ws);
    if (intent?.member) delete intent.member.quickChangePending;
    pending.delete(ws);
  }
  function status(ws: ControlSocket, opType: number, enabled: boolean) {
    send(ws, PUSH.COMMON_SWITCH_RES, {
      setType: 2, opType, openType: Number(enabled), quickChangeState: enabled,
      globalQuickChangeClose: false,
    });
  }
  function current({ ws, session, table }: Intent) {
    return runtime.registry.session(ws) === session && !sessions.socketState(ws).closed &&
      !session.superseded && session.authenticated !== false && session.inRoom &&
      !session.roomClosing && !session.roomLeave && session.roomId === table.roomId &&
      runtime.registry.getTable(table.roomId, session.agentId, session.gameId) === table;
  }
  function eligible(intent: Intent) {
    const { table, session, member, manual } = intent;
    if (!supported(table) ||
        table.casinoBankers?.entries.some((e) => !e.removed && e.uid === session.userId)) return false;
    if (!member) return manual && !table.members.some((m) => m.uid === session.userId) &&
      table.observers.some((o) => o.uid === session.userId);
    return table.members.includes(member) && !member.bot && !member.disconnected &&
      !member.pendingDeparture && !member.standAfterRound && !member.carryDeadline;
  }
  function request(
    ws: ControlSocket, rawSession: MessageSession, source: object, msgid: number, opType: number,
  ) {
    if (rawSession.userId == null) return;
    // A rejected renewal or failed settlement must not leave a switch armed.
    const apply = () => applyRequest({
      ws, session: rawSession as Intent["session"], table: source as Desk,
      manual: msgid === SEND.QUICK_CHANGE_TABLE,
    }, opType);
    if (wallet.deliver) wallet.deliver(apply);
    else apply();
  }
  function applyRequest(intent: Intent, opType: number) {
    if (!current(intent)) return;
    const { ws, session, table, manual } = intent;
    const previous = pending.get(ws);
    if (previous && (previous.session !== session || previous.table !== table)) cancel(ws);
    if (!manual && opType === 2) cancel(ws);
    if (manual || opType === 1) {
      const member = table.members?.find((m) => m.uid === session.userId);
      intent.member = member;
      if (!eligible(intent) || (manual && !ready(intent))) {
        if (manual) send(ws, PUSH.QUICK_CHANGE_FAIL, {});
        else status(ws, opType, false);
        return;
      }
      if (!pending.has(ws)) {
        pending.set(ws, intent);
        if (member) Object.defineProperty(member, "quickChangePending", { value: true, configurable: true });
      }
    }
    if (!manual) status(ws, opType, pending.has(ws));
  }

  function move(intent: Intent, to: Desk, game: Game, next?: Chair) {
    const { session, table, member, ws, manual } = intent;
    const old = ctxOf(ws, session, table as unknown as RoomState);
    const uid = session.userId;
    if (member) {
      if (next) {
        features.recordCarryOut(table, member, next.point);
        attachSeat(game, to, session, next, next.point);
      } else {
        // Casino blackjack uses the wallet directly and binds a display seat.
        next = game.sit(to, session, { wallet }, { buyIn: 0 })!;
        if (!next) throw new Error("No available wallet seat");
      }
      if (table.hand)
        Object.defineProperty(member, "departureSession", { value: session, configurable: true });
      table.members = table.members.filter((m) => m !== member);
    }
    table.observers = table.observers.filter((o) => o.uid !== uid);
    lifecycle.noteDeparture(table, member || session, table.roomFeatures?.totalHands || 0);
    cancel(ws);
    session.roomId = to.roomId;
    session.gameId = to.gameId;
    session.roomHydrating = false;
    delete session.seatView;
    to.standby = false;
    if (next) game.queueStart(to);
    const ctx = ctxOf(ws, session, to as unknown as RoomState);
    if (member) old.io.broadcast(PUSH.USER_STANDUP_ROOM, uid);
    old.io.broadcast(PUSH.USER_LEVEL_ROOM, { roomId: table.roomId, uid, type: 1 });
    features.pushObservers({ table, io: old.io });
    if (!manual) {
      send(ws, PUSH.JOIN_MATCH_QUEUE, {});
      send(ws, PUSH.EXIT_MATCH_QUEUE, 0);
      status(ws, 0, false);
    }
    game.onJoin(ctx);
    if (next) ctx.io.broadcast(PUSH.JOIN_ROOM, game.publicMember(next));
    game.onLoginRoom(ctx);
    features.pushObservers({ table: to, io: ctx.io });
    deps.sendWalletPoint(ws, session);
  }

  async function attempt(intent: Intent) {
    const { ws, session, table, member } = intent;
    if (intent.busy) return;
    if (!current(intent)) return cancel(ws);
    const fail = () => {
      if (pending.get(ws) !== intent) return;
      cancel(ws);
      if (!current(intent)) return;
      if (intent.manual) send(ws, PUSH.QUICK_CHANGE_FAIL, {});
      else status(ws, 0, false);
    };
    if (!eligible(intent)) return fail();
    if (!ready(intent)) return intent.manual ? fail() : undefined;
    intent.busy = true;
    try {
      await pool.prepareIndices(table.agentId, table.cfg);
      const valid = await sessions.withSession(ws, async () => {
        let destination: Desk | undefined;
        const change = async () => {
          await wallet.prepareEntry?.(session, table);
          if (pending.get(ws) !== intent || !current(intent) || !eligible(intent)) return fail();
          if (!ready(intent)) return intent.manual ? fail() : undefined;
          const sourceGame = deps.gameOf(table.roomType, table) as Game;
          if (member && sourceGame.shouldStandAfterRound(table, member)) {
            fail();
            send(ws, 9999, { msgCode: 0, errorMsg: "剩余筹码不足，无法换到同档牌桌" });
            return;
          }
          const funding = seatFundingOf(table);
          const target = pool.quickTarget(table, (candidate) => {
            const other = candidate as Desk;
            return supported(other) && !blocked(other) && seatFundingOf(other) === funding &&
              !other.members.some((m) => m.uid === session.userId) && allowsHumanSeat(other, session);
          }) as Desk | null;
          if (!target) return fail();
          const game = deps.gameOf(target.roomType, target) as Game;
          let next: Chair | undefined;
          if (member && funding !== "wallet") {
            next = prepareSeat(game, target, session, member.point) || undefined;
            if (!next || !wallet.transferCarry) return fail();
            wallet.transferCarry(session, table, member, target, next);
          }
          const publish = () => {
            destination = target;
            move(intent, target, game, next);
          };
          if (wallet.deliver) wallet.deliver(publish);
          else publish();
        };
        // Run after the triggering bet/tick has committed. Release + reserve
        // must never share a transaction with a wager or a settlement.
        if (wallet.run) await wallet.run(change, runtime as unknown as AuthorityRuntime, "entry");
        else await change();
        if (!destination) return;
        const updated = await sessions.updateRoom(session, destination).catch((error) => {
          runtime.log.error("quick change room lease update failed", error);
          return false;
        });
        if (!updated) {
          session.superseded = true;
          send(ws, PUSH.USER_LOGIN_KICKOUT);
          ws.close?.(1000, "Game session lease lost");
        }
      });
      if (valid === false && pending.get(ws) === intent) cancel(ws);
    } catch (error) {
      runtime.log.error("quick table change failed", error);
      fail();
    } finally {
      intent.busy = false;
    }
  }
  function flush(ws?: ControlSocket) {
    if (!pending.size || wallet.managed?.()) return;
    if (ws) {
      const intent = pending.get(ws);
      return intent ? attempt(intent) : undefined;
    }
    return Promise.all([...pending.values()].map(attempt));
  }
  return { cancel, hasPending: () => pending.size > 0, request, flush };
}
