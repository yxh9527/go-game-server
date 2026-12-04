import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "../../../..");

const skillsToCheck = [
  {
    skillPath: ".codex/skills/cocos-creator-2x-network-export/SKILL.md",
    requiredCommands: ["bun ./.codex/skills/cocos-creator-2x-network-export/scripts/export_current_tab.mjs"],
  },
  {
    skillPath: ".codex/skills/laya-network-export/SKILL.md",
    requiredCommands: ["bun ./.codex/skills/laya-network-export/scripts/export_current_tab.mjs"],
  },
  {
    skillPath: ".codex/skills/bundle-proto-recovery/SKILL.md",
    requiredCommands: [
      "bun ./.codex/skills/bundle-proto-recovery/scripts/validate_proto.mjs",
      "bun ./.codex/skills/bundle-proto-recovery/scripts/generate_ts_from_proto.mjs",
    ],
  },
  {
    skillPath: ".codex/skills/test888-fg-electronic/SKILL.md",
    requiredCommands: [
      "bun ./.codex/skills/test888-fg-electronic/scripts/open_fg_electronic.mjs",
      "bun ./.codex/skills/test888-fg-electronic/scripts/open_fg_game.mjs",
    ],
  },
  {
    skillPath: ".codex/skills/clientapi-config-sync-playwright/SKILL.md",
    requiredCommands: ["bun ./.codex/skills/clientapi-config-sync-playwright/scripts/sync_from_open_game.mjs"],
  },
  {
    skillPath: ".codex/skills/record-game-resource-export/SKILL.md",
    requiredCommands: ["bun ./.codex/skills/record-game-resource-export/scripts/format_record_js.mjs"],
  },
  {
    skillPath: ".codex/skills/game-dev/SKILL.md",
    requiredCommands: [
      "bun ./.codex/skills/game-dev/scripts/open_game_local.mjs",
      "bun ./.codex/skills/game-dev/scripts/check_ws_debug.mjs",
    ],
  },
  {
    skillPath: ".codex/skills/sgjjsk-proto-export/SKILL.md",
    requiredCommands: ["bun ./.codex/skills/sgjjsk-proto-export/scripts/export_sgjjsk_protos.mjs"],
  },
];

const expectedEntrypoints = [
  ".codex/skills/cocos-creator-2x-network-export/scripts/export_current_tab.mjs",
  ".codex/skills/laya-network-export/scripts/export_current_tab.mjs",
  ".codex/skills/bundle-proto-recovery/scripts/validate_proto.mjs",
  ".codex/skills/bundle-proto-recovery/scripts/generate_ts_from_proto.mjs",
  ".codex/skills/test888-fg-electronic/scripts/open_fg_electronic.mjs",
  ".codex/skills/test888-fg-electronic/scripts/open_fg_game.mjs",
  ".codex/skills/clientapi-config-sync-playwright/scripts/sync_from_open_game.mjs",
  ".codex/skills/record-game-resource-export/scripts/format_record_js.mjs",
  ".codex/skills/game-dev/scripts/check_ws_debug.mjs",
  ".codex/skills/game-dev/scripts/open_game_local.mjs",
  ".codex/skills/sgjjsk-proto-export/scripts/export_sgjjsk_protos.mjs",
];

for (const relativePath of expectedEntrypoints) {
  assert.ok(existsSync(path.join(rootDir, relativePath)), `Missing Bun-friendly entrypoint: ${relativePath}`);
}

const bannedShFiles = [
  ".codex/skills/cocos-creator-2x-network-export/scripts/export_current_tab.sh",
  ".codex/skills/laya-network-export/scripts/export_current_tab.sh",
  ".codex/skills/bundle-proto-recovery/scripts/validate_proto.sh",
  ".codex/skills/bundle-proto-recovery/scripts/generate_ts_from_proto.sh",
  ".codex/skills/test888-fg-electronic/scripts/open_fg_electronic.sh",
  ".codex/skills/test888-fg-electronic/scripts/open_fg_game.sh",
  ".codex/skills/clientapi-config-sync-playwright/scripts/sync_from_open_game.sh",
  ".codex/skills/record-game-resource-export/scripts/format_record_js.sh",
  ".codex/skills/game-dev/scripts/check_ws_debug.sh",
  ".codex/skills/game-dev/scripts/open_game_local.sh",
  ".codex/skills/sgjjsk-proto-export/scripts/export_sgjjsk_protos.sh",
];

for (const relativePath of bannedShFiles) {
  assert.equal(existsSync(path.join(rootDir, relativePath)), false, `Legacy shell entrypoint still exists: ${relativePath}`);
}

for (const { skillPath, requiredCommands } of skillsToCheck) {
  const fullPath = path.join(rootDir, skillPath);
  const content = readFileSync(fullPath, "utf8");
  assert.equal(content.includes(".sh"), false, `Skill doc still references .sh: ${skillPath}`);
  for (const command of requiredCommands) {
    assert.ok(content.includes(command), `Skill doc is missing command "${command}" in ${skillPath}`);
  }
}

console.log("newServer Bun skill entrypoints are present and documented.");
