import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { parse } from "acorn";
import type {
  DatabaseConfigDocument,
  DatabaseRenameOptions,
  DatabaseRenameReport,
  GoDeclaration,
} from "../../scripts/maintenance-types.ts";
import {
  backendServices,
  databaseConfigPatch,
  renameBackendDatabases,
} from "../../scripts/rename-backend-databases.mts";

function temporary(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gogame-typed-maintenance-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function write(root: string, file: string, text: string) {
  const destination = path.join(root, file);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, text);
}

test("actual maintenance exports constrain configuration patches and reports without treating parsed YAML as validated", () => {
  const verify = (
    options: DatabaseRenameOptions,
    report: DatabaseRenameReport,
    document: DatabaseConfigDocument,
    declaration: GoDeclaration,
  ) => {
    databaseConfigPatch("mysql: {}");
    renameBackendDatabases("fixture", options);
    // @ts-expect-error YAML patch input is source text.
    databaseConfigPatch({ mysql: {} });
    // @ts-expect-error Applying changes requires a boolean option.
    options.apply = "true";
    // @ts-expect-error A raw database value remains unknown until the original allow-list check.
    const database: string = document.mysql.player.database;
    // @ts-expect-error Reports retain concrete old/new database names.
    report.changes[0].after.manager = 123;
    // @ts-expect-error Go declaration bodies remain text.
    declaration.text = 42;
    void database;
  };
  void verify;
});

test("typed database renaming validates all services before writing, rolls back earlier writes and remains repeatable", (t) => {
  const root = temporary(t),
    originals = new Map<string, string>();
  for (const service of backendServices) {
    const source =
      '# preserved\r\nmysql:\r\n  manager:\r\n    database: fg_web_manager\r\n    password: "fixture:secret"\r\n  player:\r\n    database: fg_player # retained\r\nredis:\r\n  host: localhost\r\n';
    write(root, service + "/config.yaml", source);
    originals.set(path.join(root, service, "config.yaml"), source);
  }
  assert.equal(renameBackendDatabases(root).changes.length, 6);
  assert.equal(fs.existsSync(path.join(root, "backups")), false);
  const last = path.join(root, backendServices.at(-1)!, "config.yaml"),
    lastSource = originals.get(last)!;
  fs.writeFileSync(last, lastSource.replace("fg_player", "other_project"));
  assert.throws(() => renameBackendDatabases(root, { apply: true }), /review/);
  assert.equal(fs.existsSync(path.join(root, "backups")), false);
  for (const [file, source] of originals)
    assert.equal(
      fs.readFileSync(file, "utf8"),
      file === last ? source.replace("fg_player", "other_project") : source,
    );
  fs.writeFileSync(last, lastSource);
  const originalWrite = fs.writeFileSync,
    failing = path.join(root, backendServices[2], "config.yaml");
  const mocked = t.mock.method(
    fs,
    "writeFileSync",
    (...args: Parameters<typeof fs.writeFileSync>) => {
      if (String(args[0]) === failing) throw Error("simulated configuration write failure");
      return originalWrite(...args);
    },
  );
  assert.throws(
    () => renameBackendDatabases(root, { apply: true }),
    /simulated configuration write failure/,
  );
  mocked.mock.restore();
  for (const [file, source] of originals) assert.equal(fs.readFileSync(file, "utf8"), source);
  const report = renameBackendDatabases(root, { apply: true });
  assert.equal(report.changes.length, 6);
  assert.ok(report.backup);
  for (const [file, source] of originals) {
    assert.equal(fs.readFileSync(file, "utf8"), databaseConfigPatch(source).content);
    assert.equal(
      fs.readFileSync(path.join(report.backup, path.relative(root, file)), "utf8"),
      source,
    );
  }
  const backups = fs.readdirSync(path.join(root, "backups"));
  assert.deepEqual(renameBackendDatabases(root, { apply: true }).changes, []);
  assert.deepEqual(fs.readdirSync(path.join(root, "backups")), backups);
});

test("typed finance source migration preserves legacy methods and quoted/commented braces, and rejects a repeated run before writing", (t) => {
  const root = temporary(t),
    target = path.join(root, "target"),
    reference = path.join(root, "reference");
  write(
    target,
    "micro_service/proto/lottery.proto",
    "service LotteryService {\n rpc Legacy (Old) returns (Old);\n}\nmessage Old {}\n",
  );
  write(target, "micro_service/proto/base.proto", "enum Code {\n    OK = 0;\n}\n");
  write(target, "lottery/dao/redis.go", "package dao\nfunc Existing() { /* legacy */ }\n");
  write(
    target,
    "app/entity/record.go",
    "package entity\ntype CacheRecordsReq struct {\n Old string\n}\n",
  );
  write(
    target,
    "lottery/rpc/service.go",
    'package rpc\nimport "lottery/dao"\ntype LotteryService struct {\n legacy int\n}\nfunc initService(){tmp.initRecordsCache()}\n',
  );
  const names = [
    "Bet",
    "PrePay",
    "RenewReservation",
    "Settlement",
    "GetRoundFinanceState",
    "CancelBet",
    "GetPoolControlDecision",
  ];
  write(
    reference,
    "micro_service/proto/lottery.proto",
    "service LotteryService {\n" +
      names.map((name) => " rpc " + name + " (Request) returns (Response);").join("\n") +
      "\n}\nmessage Request {}\nmessage Response {}\n",
  );
  for (const file of [
    "service.go",
    "pool_control_decision.go",
    "service_test.go",
    "pool_control_decision_test.go",
  ])
    write(
      reference,
      "lottery/rpc/" + file,
      "package rpc\nfunc Example(){dao.CacheIns().GetPool(1)}\n",
    );
  write(
    reference,
    "lottery/dao/cache.go",
    [
      "package dao",
      "func (c *Cache) GetPool() string {",
      " raw := `brace }`",
      " // } ignored",
      " /* { } ignored */",
      " if true { return raw }",
      ' return "}"',
      "}",
      "func poolValue() int { return 1 }",
      "func Unwanted() { }",
      "",
    ].join("\n"),
  );
  write(
    reference,
    "lottery/dao/redis.go",
    [
      "package dao",
      "var (",
      " marker = 1",
      ")",
      'func EncodeReservationLedger() string { return "}" }',
      "type CancelWalletRefundResult struct{}",
      "// RefundPlayerCurrencyWithCancelMarker",
      "func RefundPlayerCurrencyWithCancelMarker() {}",
      "type ReserveWithLedgerResult struct{}",
      "// TryReserveAgentPoolWithLedger",
      "func TryReserveAgentPoolWithLedger() {}",
      "type ReleaseWithLedgerResult struct{}",
      "// ReleaseAgentReservedWithLedger",
      "func ReleaseAgentReservedWithLedger() {}",
      "func Existing() { /* reference must not replace legacy */ }",
      "func NewRedisDao() {}",
      "",
    ].join("\n"),
  );
  write(
    reference,
    "lottery/dao/reservation_ledger_test.go",
    "package dao\n// original ledger regression\n",
  );
  const script = fileURLToPath(
      new URL("../../scripts/integrate-unified-finance.mts", import.meta.url),
    ),
    run = () =>
      spawnSync(process.execPath, [script, target, reference], {
        encoding: "utf8",
        windowsHide: true,
      });
  const result = run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const cache = fs.readFileSync(path.join(target, "lottery/dao/unified_cache.go"), "utf8");
  assert.match(cache, /func \(c \*Cache\) GetUnifiedPool\(\)/);
  assert.match(cache, /raw := `brace }`/);
  assert.match(cache, /return "}"/);
  assert.doesNotMatch(cache, /Unwanted/);
  const redis = fs.readFileSync(path.join(target, "lottery/dao/unified_redis.go"), "utf8");
  assert.match(redis, /func EncodeReservationLedger/);
  assert.doesNotMatch(redis, /func Existing|func NewRedisDao/);
  assert.match(fs.readFileSync(path.join(target, "lottery/dao/redis.go"), "utf8"), /legacy/);
  const wrappers = fs.readFileSync(path.join(target, "lottery/rpc/service_unified.go"), "utf8");
  for (const name of names) assert.ok(wrappers.includes("func(d *LotteryService)" + name + "("));
  const protocol = fs.readFileSync(path.join(target, "micro_service/proto/lottery.proto"), "utf8");
  assert.match(protocol, /rpc Legacy/);
  assert.match(protocol, /rpc Bet/);
  assert.match(
    fs.readFileSync(path.join(target, "lottery/unified/service.go"), "utf8"),
    /package unified[\s\S]*GetUnifiedPool/,
  );
  const before = fs.readFileSync(path.join(target, "lottery/rpc/service.go"));
  const repeated = run();
  assert.notEqual(repeated.status, 0);
  assert.match(repeated.stderr, /already exists/);
  assert.deepEqual(fs.readFileSync(path.join(target, "lottery/rpc/service.go")), before);
  assert.equal(
    fs.readFileSync(path.join(target, "micro_service/proto/lottery.proto"), "utf8"),
    protocol,
  );
});

test("typed hall status updater processes only an isolated copy and produces repeatable valid JavaScript", (t) => {
  const root = temporary(t),
    chunks = "static/hall/_next/static/chunks",
    names = [
      "434-da255fd00b51666b.js",
      "553.bbe3bc413ea4869f.js",
      "345.9de70229d91b0fcc.js",
      "194.814b8c8dec766fa3.js",
      "726.ed0f4d2a88a2c3e3.js",
    ];
  const originals = new Map<string, Buffer>();
  for (const name of names) {
    const source = new URL("../../" + chunks + "/" + name, import.meta.url),
      bytes = fs.readFileSync(source);
    originals.set(name, bytes);
    const destination = path.join(root, chunks, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, bytes);
  }
  const source = fs.readFileSync(
      new URL("../../scripts/update-hall-room-status.ts", import.meta.url),
      "utf8",
    ),
    anchor = /from\s+["']\.\.\/hall\/src\/room-status-view\.ts["']/;
  assert.match(source, anchor);
  write(
    root,
    "scripts/update-hall-room-status.mts",
    source.replace(
      anchor,
      "from " + JSON.stringify(new URL("../../hall/src/room-status-view.ts", import.meta.url).href),
    ),
  );
  const run = () =>
      spawnSync(process.execPath, [path.join(root, "scripts/update-hall-room-status.mts")], {
        encoding: "utf8",
        windowsHide: true,
      }),
    first = run();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const patched = new Map(
    names.map((name) => [name, fs.readFileSync(path.join(root, chunks, name), "utf8")]),
  );
  for (const code of patched.values()) parse(code, { ecmaVersion: "latest", sourceType: "script" });
  const second = run();
  assert.equal(second.status, 0, second.stdout + second.stderr);
  for (const [name, code] of patched)
    assert.equal(fs.readFileSync(path.join(root, chunks, name), "utf8"), code);
  for (const [name, bytes] of originals)
    assert.deepEqual(
      fs.readFileSync(new URL("../../" + chunks + "/" + name, import.meta.url)),
      bytes,
    );
});
