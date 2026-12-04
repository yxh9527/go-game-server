import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import type {
  AssetFetcher,
  ClientAssetSyncOptions,
  HallCardSyncOptions,
  UserCenterSyncReport,
  CocosBundleConfig,
} from "../../scripts/asset-sync-types.ts";
import { syncAssets, cliOptions, importFiles } from "../../scripts/sync-client-assets.ts";
import { syncHallCardAssets } from "../../scripts/sync-hall-card-assets.ts";
import { syncUserCenterAssets } from "../../scripts/sync-user-center-assets.ts";

test("actual asset sync entry contracts constrain roots, transport bytes, progress and reports", () => {
  const verify = (
    client: ClientAssetSyncOptions,
    hall: HallCardSyncOptions,
    fetcher: AssetFetcher,
    report: UserCenterSyncReport,
    config: CocosBundleConfig,
  ) => {
    syncAssets(client);
    syncHallCardAssets(hall);
    syncUserCenterAssets({ audit: true });
    // @ts-expect-error Client synchronization needs an explicit local version directory.
    syncAssets({ audit: true });
    // @ts-expect-error Hall audit is a boolean option, not an unparsed CLI token.
    hall.audit = "true";
    // @ts-expect-error Bundle selections are names, not numeric IDs.
    client.bundles = [61];
    // @ts-expect-error Progress callbacks receive the original resource path.
    client.onProgress = (file: number) => {};
    // @ts-expect-error A downloader must provide response bytes, not text as an array buffer.
    fetcher = async () => ({ ok: true, status: 200, arrayBuffer: async () => "PNG" });
    // @ts-expect-error Error objects keep the original unknown message until a consumer narrows it.
    const message: string = report.errors[0].error;
    // @ts-expect-error Import file paths have concrete string values.
    importFiles(config).set(0, 100);
    // @ts-expect-error CLI output has a concrete resolved root.
    const root: number = cliOptions(["--audit"]).root;
    void fetcher;
    void message;
    void root;
  };
  void verify;
});

test("typed client transport retains the original retry limit and treats a concurrent exclusive create as existing data", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "gogame-typed-assets-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "src"));
  await fs.writeFile(
    path.join(root, "src/settings.1234.js"),
    'window._CCSettings={bundleVers:{Main:"abcd"}};',
  );
  const config = {
      name: "Main",
      importBase: "import",
      nativeBase: "native",
      deps: [],
      versions: {},
    },
    attempts = new Map<string, number>();
  const fetcher: AssetFetcher = async (url, options) => {
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.redirect, "follow");
    const name = url.pathname.split("/").at(-1)!,
      count = (attempts.get(name) || 0) + 1;
    attempts.set(name, count);
    if (name === "config.abcd.json")
      return count < 3
        ? new Response("temporary", { status: 503 })
        : new Response(JSON.stringify(config));
    assert.equal(name, "index.abcd.js");
    // A second writer won the race after the initial ENOENT; preserve its original.
    await fs.writeFile(path.join(root, "assets/Main/index.abcd.js"), "original concurrent writer");
    return new Response("download must not overwrite the winner");
  };
  const report = await syncAssets({
    root,
    source: "https://example.invalid/2.0.1279/",
    all: true,
    fetcher,
  });
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.checkedBundles, ["Main"]);
  assert.deepEqual(report.downloaded, ["assets/Main/config.abcd.json"]);
  assert.equal(attempts.get("config.abcd.json"), 3);
  assert.equal(attempts.get("index.abcd.js"), 1);
  assert.equal(
    await fs.readFile(path.join(root, "assets/Main/index.abcd.js"), "utf8"),
    "original concurrent writer",
  );
  const audited = await syncAssets({
    root,
    all: true,
    audit: true,
    fetcher: async () => assert.fail("audit must stay offline"),
  });
  assert.deepEqual(audited.errors, []);
  assert.deepEqual(audited.missing, []);
  assert.equal(audited.existing, 2);
});

test("typed personal-center synchronization preserves valid originals and reports invalid existing images without overwriting", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "gogame-typed-user-assets-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const hall = path.join(root, "hall"),
    chunks = [
      "pages/user-center-a49803c295170ddd.js",
      "832-7498b6b2aa7730de.js",
      "725-7aca9f45a6dd3f1d.js",
      "903-32a74abc84f530c1.js",
    ];
  await fs.mkdir(path.join(hall, "_next/static/chunks/pages"), { recursive: true });
  await fs.mkdir(path.join(hall, "_next/static/css"), { recursive: true });
  for (const file of chunks)
    await fs.writeFile(
      path.join(hall, "_next/static/chunks", file),
      '"/l01/img/user-center/avatar.png"',
    );
  await fs.writeFile(
    path.join(hall, "_next/static/css/fixture.css"),
    "a{background:url(/l01/img/record/row.png)}b{background:url(/l01/img/ignored.png)}",
  );
  const invalid = path.join(hall, "l01/img/fund-details/point_0.png");
  await fs.mkdir(path.dirname(invalid), { recursive: true });
  await fs.writeFile(invalid, "existing invalid image");
  const source = await fs.readFile(
    new URL("../../scripts/sync-user-center-assets.ts", import.meta.url),
    "utf8",
  );
  const anchor = /const root\s*=\s*path\.join\(repository,\s*["']static\/hall["']\);/;
  assert.match(source, anchor);
  const isolated = path.join(root, "sync-user-center-assets.mts");
  await fs.writeFile(
    isolated,
    source.replace(anchor, "const root = " + JSON.stringify(hall) + ";"),
  );
  const module = (await import(
    pathToFileURL(isolated).href
  )) as typeof import("../../scripts/sync-user-center-assets.ts");
  const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB9kAAAAASUVORK5CYII=",
      "base64",
    ),
    requested: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown) => {
    assert.ok(url instanceof URL);
    assert.equal(url.origin, "https://hall.example");
    requested.push(url.pathname);
    return new Response(png);
  });
  const report = await module.syncUserCenterAssets({ source: "https://hall.example/" });
  assert.equal(report.expected, 14);
  assert.equal(report.downloaded.length, 13);
  assert.equal(report.errors.length, 1);
  assert.equal(report.errors[0].path, "/l01/img/fund-details/point_0.png");
  assert.match(String(report.errors[0].error), /Invalid image/);
  assert.equal(await fs.readFile(invalid, "utf8"), "existing invalid image");
  assert.ok(!requested.includes("/l01/img/fund-details/point_0.png"));
  assert.ok(!requested.includes("/l01/img/ignored.png"));
  const count = requested.length,
    audited = await module.syncUserCenterAssets({ audit: true });
  assert.equal(requested.length, count);
  assert.equal(audited.existing, 13);
  assert.deepEqual(audited.downloaded, []);
  assert.deepEqual(audited.missing, []);
  assert.equal(audited.errors.length, 1);
});
