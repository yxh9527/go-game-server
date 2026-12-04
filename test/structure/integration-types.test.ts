import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type {
  AdminBuildOptions,
  AdminApplyOptions,
  AdminIntegrationManifest,
  IntegrationManifestInput,
  IntegrationFile,
  BackendIntegrationChange,
} from "../../scripts/integration-types.ts";
import { buildAdminIntegration } from "../../scripts/build-admin-integration.mts";
import { applyAdminIntegration } from "../../scripts/apply-admin-integration.mts";

function temporary(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gogame-typed-integration-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

test("actual integration exports constrain options, produced manifests and pending file operations", () => {
  const verify = (
    build: AdminBuildOptions,
    apply: AdminApplyOptions,
    manifest: AdminIntegrationManifest,
    input: IntegrationManifestInput,
    change: BackendIntegrationChange,
  ) => {
    buildAdminIntegration(build);
    applyAdminIntegration(apply);
    // @ts-expect-error Targets are explicit filesystem paths.
    buildAdminIntegration({ target: 123 });
    // @ts-expect-error Apply remains an explicit boolean, not a raw CLI string.
    apply.apply = "true";
    // @ts-expect-error Options no longer accept arbitrary deployment fields.
    build.restartServices = true;
    // @ts-expect-error The produced menu manifest retains its fixed kind.
    manifest.kind = "backend";
    // @ts-expect-error Produced hashes cannot be numeric placeholders.
    manifest.files[0].after = 1;
    // @ts-expect-error Reading a JSON container does not validate its file entries.
    const files: IntegrationFile[] = input.files;
    // @ts-expect-error Rollback destinations are paths, not numeric IDs.
    change.destination = 42;
    void files;
  };
  void verify;
});

test("typed menu builder preserves the earlier manifest and every payload when the last frontend input is unsupported", (t) => {
  const root = temporary(t),
    target = path.join(root, "target"),
    output = path.join(root, "bundle");
  const sources: Record<string, string> = {
    "NewAdminclient/src/router/routes.js": "export default [{path:'/',children:[]}];",
    "NewAdminclient/vue.config.js":
      "module.exports={devServer:{proxy:{'/api':{target:'http://api.test'}}}};",
    "adminagent/src/router/routers.js": "import Main from '@/components/main';export default [];",
    "adminagent/vue.config.js": "module.exports={devServer:{proxy:'http://api.test'}};",
  };
  for (const [file, source] of Object.entries(sources)) {
    const destination = path.join(target, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, source);
  }
  const manifest = buildAdminIntegration({ target, output }),
    manifestPath = path.join(output, "manifest.json"),
    originalManifest = fs.readFileSync(manifestPath);
  const payloads = new Map(
    manifest.files.map((entry) => [
      entry.path,
      fs.readFileSync(path.join(output, "files", entry.path)),
    ]),
  );
  const changed = "adminagent/vue.config.js",
    unsupported = "module.exports={devServer:{proxy:()=>({})}};";
  fs.writeFileSync(path.join(target, changed), unsupported);
  assert.throws(() => buildAdminIntegration({ target, output }), /Unsupported development proxy/);
  assert.deepEqual(fs.readFileSync(manifestPath), originalManifest);
  for (const [file, bytes] of payloads)
    assert.deepEqual(fs.readFileSync(path.join(output, "files", file)), bytes);
  for (const [file, source] of Object.entries(sources))
    assert.equal(
      fs.readFileSync(path.join(target, file), "utf8"),
      file === changed ? unsupported : source,
    );
});

test("typed backend application keeps unconsumed reviewed metadata in its backup and preserves validation-only mode", (t) => {
  const root = temporary(t),
    target = path.join(root, "target"),
    bundle = path.join(root, "bundle");
  fs.mkdirSync(path.join(target, "app"), { recursive: true });
  fs.mkdirSync(path.join(bundle, "files/app"), { recursive: true });
  fs.writeFileSync(path.join(target, "app/existing.go"), "old");
  fs.writeFileSync(path.join(target, "app/unrelated.go"), "user source");
  fs.writeFileSync(path.join(bundle, "files/app/existing.go"), "new");
  const manifest = {
    format: 1,
    review: { id: "local-reviewed-fixture" },
    files: [
      {
        path: "app/existing.go",
        before: hash("old"),
        after: hash("new"),
        reviewedBy: "local-fixture",
      },
    ],
  };
  fs.writeFileSync(path.join(bundle, "manifest.json"), JSON.stringify(manifest));
  const script = fileURLToPath(
    new URL("../../scripts/apply-backend-integration.mts", import.meta.url),
  );
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [script, target, "--bundle", bundle, ...args], {
      encoding: "utf8",
      windowsHide: true,
    });
  const checked = run();
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.equal(fs.readFileSync(path.join(target, "app/existing.go"), "utf8"), "old");
  assert.equal(fs.existsSync(path.join(target, "backups")), false);
  const applied = run("--apply");
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  const backups = fs.readdirSync(path.join(target, "backups"));
  assert.equal(backups.length, 1);
  const backup = path.join(target, "backups", backups[0]);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(backup, "manifest.json"), "utf8")),
    manifest,
  );
  assert.equal(fs.readFileSync(path.join(backup, "app/existing.go"), "utf8"), "old");
  assert.equal(fs.readFileSync(path.join(target, "app/existing.go"), "utf8"), "new");
  assert.equal(fs.readFileSync(path.join(target, "app/unrelated.go"), "utf8"), "user source");
  const repeated = run("--apply");
  assert.equal(repeated.status, 0, repeated.stdout + repeated.stderr);
  assert.deepEqual(fs.readdirSync(path.join(target, "backups")), backups);
});
