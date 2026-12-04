import type {
  PanelScope,
  MemoryPlayerNotes,
} from "../../game-server/src/core/player-panel-service-types.ts";
import type { PlayerNote } from "../../shared/player-panel-types.ts";
export function createMemoryPlayerNotes(): MemoryPlayerNotes {
  const notes = new Map<string, PlayerNote>(),
    used = new Map<string, number>(),
    key = (scope: PanelScope) => [scope.agentId, scope.userId, scope.targetId].join(":");
  const dayKey = (scope: PanelScope) =>
    [scope.agentId, scope.userId, Math.floor((Date.now() + 8 * 3600000) / 86400000)].join(":");
  return {
    async get(scope: PanelScope) {
      return { ...(notes.get(key(scope)) || { remarkName: "", remarkMessage: "", mark: 0 }) };
    },
    async set(scope: PanelScope, patch: PlayerNote) {
      const value = { ...(await this.get(scope)), ...patch };
      notes.set(key(scope), value);
      return { ...value };
    },
    async quota(scope: PanelScope) {
      return Math.max(0, 20 - (used.get(dayKey(scope)) || 0));
    },
    async consume(scope: PanelScope) {
      const current = used.get(dayKey(scope)) || 0;
      if (current >= 20) throw Object.assign(new Error("今日免费道具次数已用完"), { status: 409 });
      used.set(dayKey(scope), current + 1);
      return 19 - current;
    },
  };
}
