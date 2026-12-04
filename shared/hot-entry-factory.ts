import path from "node:path";
import { compileFunction } from "node:vm";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";
import { installHotResolver } from "./hot-loader.ts";
import { planHotSourcePins, applySourceEdits } from "./hot-source-pins.ts";
import type {
  AnyNode,
  Identifier,
  Literal,
  Property,
  RestElement,
  FunctionDeclaration,
  ClassDeclaration,
} from "acorn";
import type {
  HotFactoryOptions,
  HotImporter,
  HotNamespace,
  HotSourceEdit,
  HotPreparedFactory,
  HotLoad,
} from "./hot-loader-types.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
export const collectibleEntryFiles = Object.freeze(
  ["game-server/src/create-handler.ts", "hall/src/create-app.ts", "match/src/create-app.ts"].map(
    (file) => path.join(root, file),
  ),
);
// Reviewed dependencies contain functions/constants or markup, with no room,
// wallet, socket, timer or other resident state created at module evaluation.
export const collectibleDependencyFiles = Object.freeze(
  [
    "game-server/src/codec.ts",
    "hall/src/decode.ts",
    "hall/src/to-client.ts",
    "match/src/admin-page.ts",
    "match/src/admin-forms.ts",
  ].map((file) => path.join(root, file)),
);
// Explicitly reviewed game wrappers.
// The five arcade wrappers construct a game instance;
// unchanged wrappers must reuse it rather than instantiate per request.
export const collectibleGameEntryFiles = Object.freeze(
  [
    "catalog.ts",
    ...[
      "holdem",
      "baccarat",
      "dragon-tiger",
      "ggl-mjhl",
      "ggl-queen",
      "zjh",
      "niuniu",
      "sss",
      "blackjack",
      "sgay",
      "mahjong",
      "hundred-holdem",
      "hundred-zjh",
      "hundred-niuniu",
      "hundred-blackjack",
      "hundred-mahjong",
      "arcade-bcbm",
      "arcade-slwh",
      "arcade-fqzs",
      "arcade-mjzl",
      "arcade-qwby",
    ].map((game) => game + "/index.ts"),
  ].map((file) => path.join(root, "game-server/src/games", file)),
);
// Concrete classes have no independent process state: room/hand/chip state
// belongs to tables, while these classes hold configuration and engine refs.
export const collectibleGameClassFiles = Object.freeze(
  [
    "games/holdem/HoldemGame.ts",
    "games/zjh/ZjhGame.ts",
    "games/niuniu/NiuniuGame.ts",
    "games/sss/SssGame.ts",
    "games/blackjack/BlackjackGame.ts",
    "games/sgay/SgayGame.ts",
    "games/mahjong/MahjongGame.ts",
    "games/baccarat/BaccaratGame.ts",
    "games/dragon-tiger/DragonTigerGame.ts",
    "games/ggl-mjhl/GglMjhlGame.ts",
    "games/ggl-queen/GglQueenGame.ts",
    "games/hundred-holdem/HundredHoldemGame.ts",
    "games/hundred-zjh/HundredZjhGame.ts",
    "games/hundred-niuniu/HundredNiuniuGame.ts",
    "games/hundred-blackjack/HundredBlackjackGame.ts",
    "games/hundred-mahjong/HundredMahjongGame.ts",
    "core/TurntableGame.ts",
  ].map((file) => path.join(root, "game-server/src", file)),
);
export const collectibleGameBaseFiles = Object.freeze(
  [
    "core/GameBase.ts",
    "core/SeatGame.ts",
    "core/HundredGame.ts",
    "core/CardShoeGame.ts",
    "core/BairenGame.ts",
    "core/SlotsGame.ts",
    "games/ggl-core/GglGame.ts",
  ].map((file) => path.join(root, "game-server/src", file)),
);
export const collectibleGameEngineFiles = Object.freeze(
  [
    "core/bairen-engine.ts",
    "core/turntable-engine.ts",
    ...[
      "holdem",
      "zjh",
      "niuniu",
      "sss",
      "sgay",
      "mahjong",
      "blackjack",
      "baccarat",
      "dragon-tiger",
      "ggl-core",
      "hundred-holdem",
      "hundred-zjh",
      "hundred-niuniu",
      "hundred-blackjack",
      "hundred-mahjong",
    ].map((game) => "games/" + game + "/engine.ts"),
  ].map((file) => path.join(root, "game-server/src", file)),
);
// Card/rule helpers own immutable templates or bounded computation caches;
// strategies use only weak hand-keyed estimates. No wallet/session/retry state
// lives here. Unselected callers and financial modules keep the native path.
export const collectibleGameHelperFiles = Object.freeze(
  [
    "holdem/cards.ts",
    "zjh/hand.ts",
    "niuniu/hand.ts",
    "sss/hand.ts",
    "sss/scoring.ts",
    "sgay/hand.ts",
    "sgay/scoring.ts",
    "blackjack/hand.ts",
    "mahjong/tiles.ts",
    "mahjong/hand.ts",
    "mahjong/scoring.ts",
    "baccarat/rules.ts",
    "dragon-tiger/rules.ts",
    "ggl-core/rules.ts",
    "hundred-holdem/hand.ts",
    "hundred-zjh/hand.ts",
    "hundred-niuniu/hand.ts",
    "hundred-blackjack/hand.ts",
    "hundred-mahjong/hand.ts",
    ...["holdem", "zjh", "niuniu", "sss", "sgay", "blackjack", "mahjong"].map(
      (game) => game + "/robot.ts",
    ),
  ].map((file) => path.join(root, "game-server/src/games", file)),
);
// Query coalescing/cache ownership stays on caller runtimes and tables. These
// modules own no result cache, retry task or resident transport of their own.
export const collectibleHistoryFiles = Object.freeze(
  [
    "shared/history-query.ts",
    "shared/holdem-replay-format.ts",
    "shared/holdem-replay-store.ts",
    "shared/native-history-snapshot.ts",
    "shared/game-history-detail.ts",
    "game-server/src/core/game-history.ts",
    "game-server/src/core/hundred-card-history.ts",
    "game-server/src/games/baccarat/history.ts",
    "game-server/src/games/ggl-core/history.ts",
    "game-server/src/games/holdem/history-response.ts",
    "game-server/src/games/holdem/replay-state.ts",
  ].map((file) => path.join(root, file)),
);
// Pricing owns only bounded calculation caches; pot/critical/wheel state is
// passed in explicitly on the hand/table, never reconstructed by module load.
export const collectibleRuleFiles = Object.freeze(
  [
    "game-server/src/games/baccarat/odds.ts",
    "game-server/src/games/dragon-tiger/odds.ts",
    "game-server/src/core/turntable-rules.ts",
    "game-server/src/games/holdem/pots.ts",
    "game-server/src/games/holdem/critical.ts",
  ].map((file) => path.join(root, file)),
);
// Projection state stays on sessions/tables. Sampling caches use weak keys;
// member's avatar directory is read-only and retains no room or wallet state.
export const collectibleCoreHelperFiles = Object.freeze(
  ["member.ts", "seat-view.ts", "wager.ts", "robot-cards.ts", "slots-reels.ts"].map((file) =>
    path.join(root, "game-server/src/core", file),
  ),
);
// Ticket task ownership stays on the resident common RPC object; these
// factories create no stock, money journal, network client or timer on load.
export const collectibleTicketFiles = Object.freeze(
  ["rpc-tickets.ts", "control-plan.ts", "reel-profile.ts"].map((file) =>
    path.join(root, "game-server/src/games/ggl-core", file),
  ),
);
// Pure financial helpers. Rollback closures belong to a caller.
export const collectibleFinanceHelperFiles = Object.freeze(
  [
    "game-server/src/wallet/money-format.ts",
    "game-server/src/wallet/transaction-state.ts",
    "shared/rpc/game-routes.ts",
  ].map((file) => path.join(root, file)),
);
// These controllers keep accounts, AsyncLocalStorage, transaction queues and
// round identities on the existing common RPC owner, not on module namespaces.
// Replacing code must not replace that owner or discard an in-flight command.
export const collectibleFinanceControllerFiles = Object.freeze(
  [
    "game-server/src/wallet/rpcWallet.ts",
    "game-server/src/wallet/authoritative.ts",
    "game-server/src/wallet/round-finance.ts",
  ].map((file) => path.join(root, file)),
);
// Complete the reviewed wallet import chain. Carry/operation state stays on
// wallet or common owners; the dev-only fallback lives in cache, not an entry.
export const collectibleWalletFacadeFiles = Object.freeze(
  ["index.ts", "carry.ts", "operations.ts", "OnlineWallet.ts", "WalletAdapter.ts"].map((file) =>
    path.join(root, "game-server/src/wallet", file),
  ),
);
// Room clocks, pools, robot profiles, subscriptions, banker work and fair-proof
// tasks remain on their existing registry/table/session owners across versions.
export const collectibleRoomRuntimeFiles = Object.freeze(
  [
    "room-lifecycle.ts",
    "room-pool.ts",
    "room-features.ts",
    "robot.ts",
    "hundred-subscriptions.ts",
    "hundred-banker.ts",
    "hundred-finance.ts",
    "fair-code.ts",
    "player-panel-records.ts",
    "seat-admission.ts",
  ].map((file) => path.join(root, "game-server/src/core", file)),
);
// Profiles, notes and gift quotas stay on room/runtime/storage owners. Final
// reports share the original runtime batch and do not acquire a second writer.
export const collectiblePlayerServiceFiles = Object.freeze(
  [
    "game-server/src/core/player-panel.ts",
    "game-server/src/core/user-center.ts",
    "shared/player-panel.ts",
    "shared/native-player-actions.ts",
    "shared/user-center.ts",
    "shared/user-center-matches.ts",
  ].map((file) => path.join(root, file)),
);
// The watcher is a separate resident transport. Hall business code and each
// request's temporary room-pool socket own no module-level runtime state.
export const collectibleHallCenterFiles = Object.freeze(
  ["hall/src/user-center.ts", "hall/src/room-pool.ts"].map((file) => path.join(root, file)),
);
// Room selection and display population are derived from caller rows/config.
// They own no room pool, login, money, timer or mutable process-wide cache.
export const collectibleHallRoomFiles = Object.freeze(
  [
    "hall/src/rooms.ts",
    "hall/src/room-population.ts",
    "hall/src/room-population-config.ts",
    "shared/holdem-room.ts",
  ].map((file) => path.join(root, file)),
);
// Query/mutation forwarding owns only the current HTTP/temporary WS request.
// Match snapshots and smart-task ownership stay on the original service/store.
export const collectibleHallRequestFiles = Object.freeze(
  ["match-client.ts", "fair-code.ts", "smart-bet.ts"].map((file) =>
    path.join(root, "hall/src", file),
  ),
);
// Pure placement/config helpers; room and instance ownership stay on runtimes.
export const collectibleRoutingFiles = Object.freeze([
  path.join(root, "shared/game-server-routing.ts"),
]);
// Markup/response adapters retain data only on their mounted application.
// Asset version lookup is separate from the native client HTTP entry.
export const collectibleHallWebFiles = Object.freeze(
  [
    "hall/src/web.ts",
    "hall/src/room-list-refresh.ts",
    "hall/src/smart-bet-page.ts",
    "shared/client-version.ts",
  ].map((file) => path.join(root, file)),
);
// RPC business facades own no transport/cache singleton. Their client getters
// remain resident; refresh replaces methods on the existing runtime services.
export const collectibleRpcAccessFiles = Object.freeze(
  [
    "adapters/rpcAdapter.ts",
    "tournaments.ts",
    ...["commonRpcProd.ts", "gatewayRpcProd.ts", "lobbyRpcProd.ts", "dataCenterStore.ts"].map(
      (file) => "implementations/prod/" + file,
    ),
  ].map((file) => path.join(root, "shared/rpc", file)),
);
// Smart tasks, payout receipts and table-owner settings stay on the original
// runtime/table/result. Replacement unwraps the existing smart-table hooks.
export const collectibleHundredControlFiles = Object.freeze(
  [
    "game-server/src/core/smart-bet.ts",
    "game-server/src/core/hundred-card-payout.ts",
    "game-server/src/core/hundred-table-owner.ts",
    "shared/cash-limits.ts",
  ].map((file) => path.join(root, file)),
);
// Session queues/leases and room registry remain on runtime. The subscription
// callback lives in the resident revocation transport, not a business version.
export const collectibleSessionFiles = Object.freeze(
  ["session-control.ts", "messages.ts", "core/hundred-lobby.ts"].map((file) =>
    path.join(root, "game-server/src", file),
  ),
);
// Asset response caches belong to each mounted HTTP app. Admin request and
// submission state is created only inside the browser/page factory.
export const collectibleClientResponseFiles = Object.freeze(
  [
    ...[
      "app.ts",
      "scratch-multi-response.ts",
      "holdem-replay-response.ts",
      "player-panel-response.ts",
      "room-ui-response.ts",
      "hundred-cleanup-response.ts",
    ].map((file) => "client-web/src/" + file),
    ...["admin-requests.ts", "admin-submissions.ts", "admin-refresh.ts"].map(
      (file) => "match/src/" + file,
    ),
  ].map((file) => path.join(root, file)),
);
// Match/table/checkpoint state and request-cache entries remain on runtime.
// The request-cache sweep timer has a separate resident transport callback.
export const collectibleTournamentFiles = Object.freeze(
  [
    "game-server/src/core/tournament.ts",
    "game-server/src/core/tournament-blinds.ts",
    "shared/tournament-control.ts",
    "shared/tournament-blinds.ts",
    "shared/tournament-registration.ts",
    "shared/tournament-ranking.ts",
    "shared/tournament-idempotency.ts",
    "shared/tournament-snapshot.ts",
  ].map((file) => path.join(root, file)),
);
// Services keep transactions in the original data-center/store and pending
// scheduler ownership on runtime. The actual interval callback stays resident.
export const collectibleMatchServiceFiles = Object.freeze(
  [
    ...[
      "tournaments.ts",
      "tables.ts",
      "payments.ts",
      "schedule.ts",
      "award.ts",
      "admin-scope.ts",
      "admin-match.ts",
      "termination-request.ts",
      "services/match.ts",
      "services/meta.ts",
      "constants.ts",
      "errors.ts",
      "envelope.ts",
    ].map((file) => "match/src/" + file),
    "shared/tournament-payment.ts",
    "match/src/distributed-tables.ts",
  ].map((file) => path.join(root, file)),
);
// Remaining data/configuration and stateless compatibility helpers.
export const collectibleRemainingBusinessFiles = Object.freeze(
  [
    "game-server/src/games/arcade-bcbm/config.ts",
    "game-server/src/games/arcade-fqzs/config.ts",
    "game-server/src/games/arcade-mjzl/config.ts",
    "game-server/src/games/arcade-qwby/config.ts",
    "game-server/src/games/arcade-slwh/config.ts",
    "game-server/src/games/baccarat/config.ts",
    "game-server/src/games/blackjack/config.ts",
    "game-server/src/games/blackjack/messages.ts",
    "game-server/src/games/dragon-tiger/config.ts",
    "game-server/src/games/ggl-mjhl/config.ts",
    "game-server/src/games/ggl-mjhl/reel-config.ts",
    "game-server/src/games/ggl-queen/config.ts",
    "game-server/src/games/ggl-queen/reel-config.ts",
    "game-server/src/games/holdem/config.ts",
    "game-server/src/games/holdem/op.ts",
    "game-server/src/games/hundred-blackjack/config.ts",
    "game-server/src/games/hundred-holdem/config.ts",
    "game-server/src/games/hundred-mahjong/config.ts",
    "game-server/src/games/hundred-niuniu/config.ts",
    "game-server/src/games/hundred-zjh/config.ts",
    "game-server/src/games/mahjong/config.ts",
    "game-server/src/games/mahjong/messages.ts",
    "game-server/src/games/niuniu/config.ts",
    "game-server/src/games/niuniu/messages.ts",
    "game-server/src/games/sgay/config.ts",
    "game-server/src/games/sgay/messages.ts",
    "game-server/src/games/sss/config.ts",
    "game-server/src/games/sss/messages.ts",
    "game-server/src/games/zjh/config.ts",
    "game-server/src/games/zjh/messages.ts",
    "game-server/src/games/blackjack/banker.ts",
    "game-server/src/games/blackjack/casino.ts",
    "game-server/src/games/baccarat/table-owner.ts",
    "game-server/src/wallet.ts",
    "game-server/src/record-cache.ts",
    "shared/finance-policy.ts",
    "shared/rpc/types/rpcTypes.ts",
    "hall/src/room-status-view.ts",
  ].map((file) => path.join(root, file)),
);
export const collectibleModuleFiles = Object.freeze([
  ...collectibleEntryFiles,
  ...collectibleDependencyFiles,
  ...collectibleGameEntryFiles,
  ...collectibleGameClassFiles,
  ...collectibleGameBaseFiles,
  ...collectibleGameEngineFiles,
  ...collectibleGameHelperFiles,
  ...collectibleHistoryFiles,
  ...collectibleRuleFiles,
  ...collectibleCoreHelperFiles,
  ...collectibleTicketFiles,
  ...collectibleFinanceHelperFiles,
  ...collectibleFinanceControllerFiles,
  ...collectibleWalletFacadeFiles,
  ...collectibleRoomRuntimeFiles,
  ...collectiblePlayerServiceFiles,
  ...collectibleHallCenterFiles,
  ...collectibleHallRoomFiles,
  ...collectibleHallRequestFiles,
  ...collectibleHallWebFiles,
  ...collectibleRpcAccessFiles,
  ...collectibleHundredControlFiles,
  ...collectibleSessionFiles,
  ...collectibleClientResponseFiles,
  ...collectibleRemainingBusinessFiles,
  ...collectibleTournamentFiles,
  ...collectibleMatchServiceFiles,
  ...collectibleRoutingFiles,
]);
const nativeImport: HotImporter = (location, options) =>
  import(location, options) as Promise<HotNamespace>;
function walk(node: AnyNode | null | undefined, visit: (node: AnyNode) => void | boolean): void {
  if (!node || typeof node !== "object") return;
  if (visit(node) === false) return;
  for (const value of Object.values(node) as unknown[]) {
    if (Array.isArray(value)) {
      for (const child of value as readonly unknown[])
        if ((child as AnyNode | null)?.type) walk(child as AnyNode, visit);
    } else if ((value as AnyNode | null)?.type) walk(value as AnyNode, visit);
  }
}
function names(pattern: AnyNode | null | undefined, out: string[]): void {
  if (!pattern) return;
  if (pattern.type === "Identifier") out.push(pattern.name);
  else if (pattern.type === "RestElement") names(pattern.argument, out);
  else if (pattern.type === "AssignmentPattern") names(pattern.left, out);
  else if (pattern.type === "ArrayPattern") for (const item of pattern.elements) names(item, out);
  else if (pattern.type === "ObjectPattern")
    for (const item of pattern.properties)
      names((item as Property).value || (item as RestElement).argument, out);
}

// Only explicitly selected files use this path. Their compiled source
// is an ordinary async function, so old code can be collected after its exports
// and handlers are released. Other modules keep the existing native ESM loader.
export function createCollectibleEntryLoader({
  entries = collectibleModuleFiles,
  resolver = installHotResolver(),
  importModule = nativeImport,
}: HotFactoryOptions = {}) {
  const selected = new Set<string | null>(entries.map((file) => path.resolve(file).toLowerCase()));
  const latest = new Map<string | null, { location: string; module: HotNamespace }>(),
    versions = new Map<string, WeakRef<HotNamespace>>(),
    pending = new Map<string, Promise<HotNamespace | null>>(),
    waiting = new Map<string, Set<string>>();
  let compiled = 0,
    failures = 0;
  function keyOf(location: string): string | null {
    try {
      const url = new URL(location);
      return url.protocol === "file:" ? path.resolve(fileURLToPath(url)).toLowerCase() : null;
    } catch {
      return null;
    }
  }
  function canonical(location: string): string {
    const url = new URL(location);
    url.searchParams.sort();
    return url.href;
  }
  function reaches(from: string, target: string): boolean {
    const seen = new Set<string>(),
      queue = [from];
    while (queue.length) {
      const next = queue.pop()!;
      if (next === target) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      for (const child of waiting.get(next) || []) queue.push(child);
    }
    return false;
  }
  async function selectedDependency(
    location: string,
    parent: string,
    ancestors: Set<string | null>,
  ): Promise<HotNamespace | null> {
    location = canonical(location);
    parent = canonical(parent);
    if (ancestors.has(keyOf(location)) || reaches(location, parent))
      throw Error("Cyclic collectible factory entries are not supported");
    let links = waiting.get(parent);
    if (!links) {
      links = new Set<string>();
      waiting.set(parent, links);
    }
    links.add(location);
    try {
      return await load(location, ancestors);
    } finally {
      links.delete(location);
      if (!links.size) waiting.delete(parent);
    }
  }
  async function dependency(
    specifier: string,
    parent: string,
    ancestors: Set<string | null>,
    options?: ImportCallOptions,
  ): Promise<HotNamespace | null> {
    let location = specifier;
    if (specifier.startsWith(".") || specifier.startsWith("file:"))
      location = new URL(specifier, parent).href;
    if (location.startsWith("file:")) {
      const url = new URL(location),
        parentURL = new URL(parent);
      location = resolver.resolve(url.href, { parentURL: parent }, (value) => ({ url: value })).url;
      // Match native resolution: content version first, inherited link last.
      // Static imports must not fork native configuration/state namespaces.
      const linked = new URL(location);
      if (linked.searchParams.has("v") && parentURL.searchParams.has("link"))
        linked.searchParams.set("link", parentURL.searchParams.get("link")!);
      location = linked.href;
      const key = keyOf(location);
      if (selected.has(key)) {
        return selectedDependency(location, parent, ancestors);
      }
    }
    return importModule(location, options);
  }
  function prepare(source: string, location: string): HotPreparedFactory {
    if (/\.[cm]?ts$/.test(new URL(location).pathname))
      source = stripTypeScriptTypes(source, { mode: "strip" });
    const ast = parse(source, { ecmaVersion: "latest", sourceType: "module" }),
      edits: HotSourceEdit[] = [],
      imports: string[] = [],
      exports: [string, string][] = [],
      removed = new Set<AnyNode>();
    let imported = "__gogameFactoryImports",
      dynamic = "__gogameFactoryImport",
      namespace = "__gogameFactoryNamespace",
      defaulted = "__gogameFactoryDefault";
    while (
      source.includes(imported) ||
      source.includes(dynamic) ||
      source.includes(namespace) ||
      source.includes(defaulted)
    ) {
      imported += "_";
      dynamic += "_";
      namespace += "_";
      defaulted += "_";
    }
    const pins = planHotSourcePins(source, location, resolver, {
      ast,
      importExpression: (expression) => dynamic + "(" + expression + ")",
    });
    edits.push(...pins.edits);
    for (const statement of ast.body) {
      if (statement.type === "ImportDeclaration") {
        removed.add(statement);
        const index = imports.push(statement.source.value as string) - 1;
        const declarations = statement.specifiers.map((item) => {
          if (item.type === "ImportNamespaceSpecifier")
            return item.local.name + "=" + imported + "[" + index + "]";
          const field =
            item.type === "ImportDefaultSpecifier"
              ? "default"
              : ((item.imported as Identifier).name ?? (item.imported as Literal).value);
          return (
            item.local.name + "=" + imported + "[" + index + "][" + JSON.stringify(field) + "]"
          );
        });
        edits.push({
          start: statement.start,
          end: statement.end,
          text: declarations.length ? "const " + declarations.join(",") + ";" : "",
        });
      } else if (statement.type === "ExportNamedDeclaration") {
        if (statement.declaration) {
          const declaration = statement.declaration;
          if (declaration.type === "VariableDeclaration") {
            for (const item of declaration.declarations) {
              const bound: string[] = [];
              names(item.id, bound);
              for (const name of bound) exports.push([name, name]);
            }
          } else if (declaration.id) exports.push([declaration.id.name, declaration.id.name]);
          else throw Error("Unsupported collectible entry export declaration");
          edits.push({ start: statement.start, end: declaration.start, text: "" });
        } else {
          removed.add(statement);
          let importedIndex: number | undefined;
          if (statement.source) importedIndex = imports.push(statement.source.value as string) - 1;
          for (const item of statement.specifiers) {
            const exported = ((item.exported as Identifier).name ??
                (item.exported as Literal).value) as string,
              local = ((item.local as Identifier).name ?? (item.local as Literal).value) as string;
            exports.push([
              exported,
              statement.source
                ? imported + "[" + importedIndex + "][" + JSON.stringify(local) + "]"
                : local,
            ]);
          }
          edits.push({ start: statement.start, end: statement.end, text: "" });
        }
      } else if (statement.type === "ExportDefaultDeclaration") {
        const declaration = statement.declaration;
        if (
          ["FunctionDeclaration", "ClassDeclaration"].includes(declaration.type) &&
          (declaration as FunctionDeclaration | ClassDeclaration).id
        ) {
          exports.push([
            "default",
            (declaration as FunctionDeclaration | ClassDeclaration).id!.name,
          ]);
          edits.push({ start: statement.start, end: declaration.start, text: "" });
        } else {
          // A default expression is a one-time value, while a named default
          // function/class exports its live local binding. A property named
          // default also gives anonymous functions/classes the native name,
          // before class static initializers run.
          exports.push(["default", defaulted]);
          edits.push({
            start: statement.start,
            end: declaration.start,
            text: "const " + defaulted + "=({default:(",
          });
          edits.push({ start: declaration.end, end: statement.end, text: ")}).default;" });
        }
      } else if (statement.type === "ExportAllDeclaration") {
        throw Error("Collectible factory entries do not support export-all declarations");
      }
    }
    walk(ast, (node) => {
      if (removed.has(node)) return false;
      if (node.type === "ImportExpression")
        edits.push({ start: node.start, end: node.start + 6, text: dynamic });
      if (
        node.type === "MemberExpression" &&
        node.object?.type === "MetaProperty" &&
        node.object.meta.name === "import"
      ) {
        if (node.computed || (node.property as Identifier).name !== "url")
          throw Error("Collectible entries only support import.meta.url");
        edits.push({ start: node.start, end: node.end, text: JSON.stringify(location) });
        return false;
      }
    });
    if (source.startsWith("#!"))
      edits.push({
        start: 0,
        end: source.indexOf("\n") < 0 ? source.length : source.indexOf("\n"),
        text: "",
      });
    source = applySourceEdits(source, edits);
    const descriptors = exports
      .map(([name, value]) => JSON.stringify(name) + ":{enumerable:true,get:()=>" + value + "}")
      .join(",");
    const body =
      '"use strict";return (async()=>{\n' +
      pins.prefix +
      source +
      "\nconst " +
      namespace +
      "=Object.create(null);Object.defineProperties(" +
      namespace +
      ",{" +
      descriptors +
      "});Object.defineProperty(" +
      namespace +
      ',Symbol.toStringTag,{value:"Module"});return Object.freeze(' +
      namespace +
      ");})();";
    // Give each compilation its own empty scope. With the default shared
    // context, V8 can retain old compilation data after exported code dies.
    // No names or prototypes are added, and globals stay in the native realm.
    const scope: Record<string, never> = Object.freeze(Object.create(null));
    return {
      run: compileFunction(body, [imported, dynamic], {
        filename: fileURLToPath(location),
        contextExtensions: [scope],
      }) as HotPreparedFactory["run"],
      imports,
    };
  }
  // Keep evaluation outside the cache lookup's async activation. Exported
  // closures must not retain that activation and its previous active module.
  async function evaluate(location: string, ancestors: Set<string | null>): Promise<HotNamespace> {
    const nextAncestors = new Set<string | null>(ancestors);
    nextAncestors.add(keyOf(location));
    const prepared = prepare(resolver.readSource(location), location);
    // Each live entry owns its selected dependencies. An old handler can
    // still use its original lazy module after the global weak cache clears.
    const ownedDependencies = new Map<string, Promise<HotNamespace | null>>();
    const localImport: HotImporter = (specifier, options) => {
      let absolute = specifier;
      if (typeof specifier === "string" && specifier.startsWith("."))
        absolute = new URL(specifier, location).href;
      if (typeof absolute === "string" && selected.has(keyOf(absolute))) {
        absolute = canonical(absolute);
        if (!ownedDependencies.has(absolute))
          ownedDependencies.set(absolute, dependency(absolute, location, nextAncestors));
        return ownedDependencies.get(absolute)!;
      }
      return dependency(absolute, location, nextAncestors, options);
    };
    const modules: (HotNamespace | null)[] = [];
    for (const specifier of prepared.imports) modules.push(await localImport(specifier));
    const module = await prepared.run(modules, (specifier, options) => {
      return localImport(specifier, options);
    });
    latest.set(keyOf(location), { location, module });
    versions.set(location, new WeakRef(module));
    while (versions.size > 256) versions.delete(versions.keys().next().value!);
    compiled++;
    return module;
  }
  async function load(
    location: string,
    ancestors = new Set<string | null>(),
  ): Promise<HotNamespace | null> {
    const key = keyOf(location);
    if (!selected.has(key) || !new URL(location).searchParams.get("v")?.startsWith("hot-"))
      return null;
    location = canonical(location);
    const active = latest.get(key);
    if (active?.location === location) return active.module;
    const old = versions.get(location)?.deref();
    if (old) return old;
    if (pending.has(location)) return pending.get(location)!;
    const task = evaluate(location, ancestors);
    pending.set(location, task);
    try {
      return await task;
    } catch (error) {
      failures++;
      throw error;
    } finally {
      pending.delete(location);
    }
  }
  return {
    load: load as HotLoad,
    handles(location: string) {
      return selected.has(keyOf(location));
    },
    stats() {
      let dependencyWaits = 0;
      for (const links of waiting.values()) dependencyWaits += links.size;
      return {
        activeEntries: latest.size,
        weakVersions: versions.size,
        pendingEntries: pending.size,
        dependencyWaits,
        compiledEntries: compiled,
        compileFailures: failures,
      };
    },
  };
}
