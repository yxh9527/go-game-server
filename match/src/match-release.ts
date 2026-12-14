import type { GameRuntime } from "../../shared/types";
import { createServiceRelease } from "../../shared/service-release";
import { tournamentStore } from "../../shared/rpc/tournaments";
import { createMatchBusiness } from "./business";
import type { MatchOrchestrationDocument, MatchOrchestrationRepository } from "./types";

type Selection<T> = { id: string; value: T };
interface Releases<T> {
  currentSelection(): Promise<Selection<T>>;
  forId(id: string): Promise<T>;
}

// Running and terminal are not opposites: a finished hand can still owe charges, refunds,
// prizes, award delivery, table cleanup (including its deadline), or an outbox publication.
function owner({ row, state }: MatchOrchestrationDocument): string | undefined {
  const phase = Number(row.state);
  if (phase === 1 && state.matchRelease) return state.matchRelease;
  if (phase === 2 || state.checkpoint || state.outbox.length || state.awardsPending ||
      (phase === 3 && (!state.tablesReleased || !state.awardsNotified || state.awardsDeliveryVersion !== 2)) ||
      (phase === 4 && state.invalidated && !state.tablesReleased) ||
      state.prizes?.some((p) => p.status === "pending")) return state.matchRelease ?? "base";
  for (const uid in state.registrations) {
    const entry = state.registrations[uid];
    if (phase === 1 || entry.status === "pending" || entry.status === "refund_pending" ||
        entry.reentries?.some((e) => e.status === "pending" || e.status === "refund_pending"))
      return state.matchRelease ?? "base";
  }
}

/** One version per competition, including concurrent calls that outlive its last durable write. */
function createCompetitionDispatch<T>(repo: MatchOrchestrationRepository, releases: Releases<T>) {
  const inflight = new Map<number, { selection: Promise<T>; users: number }>();
  const pinned = new Map<number, Selection<T>>();
  async function select(id: number, proposed?: Selection<T>) {
    const saved = await repo.readMatch(id);
    if (!saved) {
      pinned.delete(id);
      throw Object.assign(new Error("比赛不存在"), { status: 404 });
    }
    const existing = owner(saved);
    if (existing !== undefined && existing === saved.state.matchRelease) {
      const cached = pinned.get(id);
      if (cached?.id === existing) return cached.value;
      const value = await releases.forId(existing);
      pinned.set(id, { id: existing, value });
      return value;
    }
    pinned.delete(id);
    const next = proposed ?? await releases.currentSelection();
    if (existing === undefined && saved.state.matchRelease === next.id) return next.value;
    // Recheck under the existing SQL authority lock; two requests/processes cannot bind
    // different releases. Never evaluate a staged graph or invoke a wallet inside this lock.
    const selected = await repo.withMatch(id, (doc) => doc.state.matchRelease = owner(doc) ?? next.id);
    if (selected === null) throw Object.assign(new Error("比赛不存在"), { status: 404 });
    return selected === next.id ? next.value : releases.forId(selected);
  }
  async function run<R>(rawId: unknown, work: (business: T) => Promise<R>, proposed?: Selection<T>) {
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error("invalid match id"), { status: 400 });
    let lease = inflight.get(id);
    if (!lease) {
      lease = { selection: select(id, proposed), users: 0 };
      inflight.set(id, lease);
    }
    lease.users++;
    try {
      return await work(await lease.selection);
    } finally {
      if (!--lease.users) inflight.delete(id);
    }
  }
  function view(doc: MatchOrchestrationDocument, proposed: Selection<T>): T | Promise<T> {
    const lease = inflight.get(doc.row.id);
    if (lease) return lease.selection;
    const id = owner(doc);
    return id === undefined || id === proposed.id ? proposed.value : releases.forId(id);
  }
  return { run, view };
}

export async function createMatchDispatch(
  runtime: GameRuntime,
  repo = tournamentStore(runtime) as unknown as MatchOrchestrationRepository,
  options?: { directory?: string; load?: (directory: string, entry: string) => Promise<unknown> },
) {
  const base = await createMatchBusiness(runtime, repo);
  type Business = typeof base;
  type Tournaments = Business["tournaments"];
  if (runtime.env !== "prod") return base;
  const releases = createServiceRelease("match/src/business.ts", base, async (raw) => {
    const module = raw as { createMatchBusiness: typeof createMatchBusiness };
    const next = await module.createMatchBusiness(runtime, repo);
    for (const group of Object.keys(base) as (keyof Business)[])
      for (const method of Object.keys(base[group]))
        if (typeof Reflect.get(next[group], method) !== "function")
          throw new Error(`Incompatible match release: ${group}.${method}`);
    return next;
  }, { ...options, log: runtime.log });
  const { run, view } = createCompetitionDispatch(repo, releases);
  const atMatch = <A extends unknown[], R>(method: (service: Tournaments) => (id: unknown, ...args: A) => Promise<R>) =>
    (id: unknown, ...args: A) => run(id, (business) => method(business.tournaments)(id, ...args));
  const latest = <A extends unknown[], R>(method: (business: Business) => (...args: A) => Promise<R>) =>
    async (...args: A) => method(await releases.current())(...args);
  // These services expose only asynchronous operations and hold no event listeners or timers.
  function currentService<K extends "matches" | "meta">(group: K): Business[K] {
    return Object.fromEntries(Object.keys(base[group]).map((name) => [name, async (...args: unknown[]) => {
      const service = (await releases.current())[group];
      const method: (...args: unknown[]) => unknown = Reflect.get(service as object, name);
      return method.apply(service, args);
    }])) as Business[K];
  }
  const matches = currentService("matches");
  matches.create = async (body) => {
    const selected = await releases.currentSelection();
    const row = await selected.value.matches.create(body);
    if (Number(row.state) === 1) await run(row.id, async () => row, selected);
    return row;
  };
  matches.publishAll = async (body, requestId, agents, snapshot) => {
    const selected = await releases.currentSelection();
    const result = await selected.value.matches.publishAll(body, requestId, agents, snapshot);
    for (const row of result.results) {
      await run(row.matchId, async () => undefined, selected);
    }
    return result;
  };
  const tournaments: Omit<Tournaments, "snapshotView" | "adminView" | "tickOne"> = {
    identify: latest((b) => b.tournaments.identify),
    async snapshot(user) {
      const selected = await releases.currentSelection();
      return selected.value.tournaments.snapshot(user, async (doc) =>
        (await view(doc, selected)).tournaments.snapshotView(doc));
    },
    history: latest((b) => b.tournaments.history),
    async listAdmin(agentId) {
      const selected = await releases.currentSelection();
      return selected.value.tournaments.listAdmin(agentId, async (doc) =>
        (await view(doc, selected)).tournaments.adminView(doc));
    },
    listSchedules: latest((b) => b.tournaments.listSchedules),
    saveSchedule: latest((b) => b.tournaments.saveSchedule),
    register: atMatch((t) => t.register),
    reenter: atMatch((t) => t.reenter),
    unregister: atMatch((t) => t.unregister),
    cancel: atMatch((t) => t.cancel),
    terminate: atMatch((t) => t.terminate),
    start: atMatch((t) => t.start),
    poll: atMatch((t) => t.poll),
    update: atMatch((t) => t.update),
    openRegistration: atMatch((t) => t.openRegistration),
    awards: atMatch((t) => t.awards),
    setPause: atMatch((t) => t.setPause),
    archive: atMatch((t) => t.archive),
    removeDraft: atMatch((t) => t.removeDraft),
    inspect: atMatch((t) => t.inspect),
    flush: atMatch((t) => t.flush),
    async tick() {
      const selected = await releases.currentSelection();
      await selected.value.tournaments.tick(
        (row, work) => run(row.id, (b) => b.tournaments.tickOne(row, work), selected));
    },
  };
  return { matches, meta: currentService("meta"), tournaments };
}
