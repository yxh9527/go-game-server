#!/usr/bin/env node
// Find the PG slot game bundle without hard-coding a content hash.
//
//   node find_game_bundle.mjs --inventory downloads/135/shell-urls.json
//   node find_game_bundle.mjs --dir downloads/135/files
//
// The inventory is the `shell-urls.json` produced by the slots-export skill.
// The directory form scans already-downloaded files and checks their content.
//
// Hashed names (`index.7a513.js`, `996b5422dd.27a51.js`) change on every frontend
// release. Only the stable directory (`assets/main/`, `/shared/<bundle>/`) and the
// bundle contents are reliable.

import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const value = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : null;
};
const inventory = value("--inventory");
const dir = value("--dir");
if (!inventory && !dir) {
  console.error("Usage: node find_game_bundle.mjs --inventory <shell-urls.json> | --dir <downloads/.../files>");
  process.exit(2);
}

function walkJson(node, out) {
  if (typeof node === "string") {
    if (/^https?:\/\//.test(node) && node.includes(".js")) out.add(node);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) walkJson(item, out);
    return;
  }
  if (node && typeof node === "object") {
    for (const v of Object.values(node)) walkJson(v, out);
  }
}

if (inventory) {
  const urls = new Set();
  walkJson(JSON.parse(fs.readFileSync(inventory, "utf8")), urls);
  const js = [...urls];
  const game = js.filter((u) => /\/assets\/main\/index\.[0-9a-z]+\.js$/i.test(u));
  const cocos = js.filter((u) => /\/assets\/resources\/index\.[0-9a-z]+\.js$/i.test(u));
  const shared = js.filter((u) => /\/shared\/[0-9a-f]{10}\/.*\.js$/i.test(u));
  console.log(JSON.stringify({ game, cocos, shared }, null, 2));
  if (!game.length) {
    console.error("No /assets/main/index.<hash>.js in inventory. Inspect networkUrls and the resource manager output.");
    process.exit(1);
  }
}

if (dir) {
  const hits = [];
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.name.endsWith(".js")) continue;
      const text = fs.readFileSync(full, "utf8");
      // Raw (obfuscated) bundles already contain these module-name literals;
      // `cc._RF.push` is assembled at runtime and must not be required here.
      if (text.includes("SGBetRequestModel") && text.includes("Protoutils")) {
        hits.push(full);
      }
    }
  }
  console.log(JSON.stringify({ game: hits }, null, 2));
  if (!hits.length) process.exit(1);
}
