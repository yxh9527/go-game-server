---
name: slots-export
description: Export slot game resources from a live browser tab through playwright-cli. Covers multi-layer HTML shells with an encrypted module manifest (PG engine games, where resources are NOT resolved by the Cocos API) and Cocos Creator 2.x/3.x bundle builds. Use for full asset capture, completeness verification, and diagnosing 404s that come from non-obvious URL rules rather than missing files.
---

# Slots Resource Export

## Identify the page shape first

A slot page can stack several engines. Do not assume the top document is the game, and do not
assume one engine serves every request. Probe each frame separately:

| Signal inside a frame | Meaning |
| --- | --- |
| `typeof cc !== "undefined" && cc.ENGINE_VERSION` | Cocos runtime in that frame |
| `typeof shell !== "undefined" && shell.context.manager` | PG shell runtime in that frame |
| `typeof cc === "undefined"` on the top document but a game iframe underneath | lobby wrapper; never take its engine version |

A real page seen in practice: outer lobby (React) → Cocos `2.4.14` fish iframe → PG `3.2.0.5`
slot iframe. The slot's own resources came from `/shared/<hash>/` and `/<gameId>/`, resolved by
`shell.context.resource.manager`, **not** by `cc.assetManager`. Applying the Cocos rules there
produces 404s on nearly every asset.

So: find the frame that owns the game, then decide which of the two URL systems below applies to
each request path. A single game can use both — a Cocos bundle for the client shell and a PG
manifest for the slot payload.

## Quick Start

Browser tab already open on the game, in one `playwright-cli` session. Pick the entry point by
engine — they are different problems and each covers what the other cannot.

PG shell game (payload **not** served through the Cocos API):

```bash
bun ./.codex/skills/slots-export/scripts/export_pg_shell_tab.mjs downloads/my-export
```

It runs `collect_shell_urls.js` in whichever frame owns the resource manager, writes
`shell-urls.json` plus `game.html`, then downloads the inventory into `files/` and emits
`download-summary.json`. Read the summary — in particular `cacheSampleMissing` — before calling
the export complete.

Cocos Creator 2.x bundle game:

```bash
bun ./.codex/skills/slots-export/scripts/export_current_tab.mjs downloads/my-export-cc
```

That path drives the engine's own loader, so it needs no manifest enumeration and is already the
complete answer for a pure Cocos build. Do not point it at a PG shell page: there the engine sees
only the wrapper and the slot payload is invisible to it.

If one page uses both (a Cocos client shell wrapping a PG slot), run the matching entry point
against the frame that owns each system.

## Cocos Creator bundles (2.x and 3.x)

Bundle roots look like `<host>/<gameId>/assets/<bundle>/` or `<host>/shared/<hash>/builtins/<bundle>/`.
Each bundle has `index.<hash>.js` and `config.<hash>.json`; the `bundleVers` table on the page
(`cc.assetManager.downloader.bundleVers`, or the `_CCSettings` blob) supplies those hashes.

URL rules, verified against real captured traffic:

| Asset kind | URL |
| --- | --- |
| bundle script | `<base>/index.<bundleVers[name].index>.js` |
| bundle config | `<base>/config.<bundleVers[name].config>.json` |
| import payload | `<base>/import/<uuid[:2]>/<uuid>.<hash>.json` |
| native payload | `<base>/native/<uuid[:2]>/<uuid>.<hash>.<ext>` |

Two places go wrong:

1. **`config.uuids` are 22-character compressed UUIDs**, not the 36-character form used in paths.
   Run the standard Cocos decode (first 2 chars kept, then each pair of base64 chars yields 3 hex
   chars, then re-insert the dashes) before building any path. Splicing the compressed value
   straight into a URL is guaranteed 404. Verification on a live 2808-uuid manifest: 113/113
   captured URLs matched `config.uuids`, and 113/113 version hashes matched.
2. **`versions.import` is `[packKey, hash, packKey, hash, ...]`**, and `config.packs` maps each
   pack key to a list of uuid indices. Assets inside one pack share that pack's hash. Indexing
   `versions.import` by uuid directly yields wrong hashes. Verification: 40/40 packed import URLs
   resolved correctly, 2804/2808 uuids resolvable.
   `versions.native` is a flat `[uuidIndex, hash, uuidIndex, hash, ...]` array instead.

Download both `import` and `native` declarations. A packed import can carry a texture's metadata
while the image bytes live under `native/`; one does not substitute for the other.

## PG shell games (encrypted manifest, non-Cocos URL rules)

This is the case that defeats manifest guessing. The chain:

```mermaid
flowchart TD
    A["index.html inline boot (obfuscated)"] --> B["XHR /shared/<hash>/index.json"]
    B --> C["per module: <hash>/index.json + index.js"]
    C --> D["assets field is encrypted<br/>XXOR with a string key"]
    D --> E["decrypted JS blob executes<br/>registers bundleInfo: baseUrl, version"]
    E --> F["bundleInfo.manager holds md5Map / extConfig"]
    F --> G["resource.manager.resolveUrl(key, bundleInfo)"]
    G --> H["CacheStorage: FCGame/<gameId>, FCShared, FCEntry"]
```

Key properties:

- `index.json` lists modules but does **not** contain the real `baseUrl`. Only the decrypted bundle
  code knows it. Deriving base paths from observed request URLs is a coincidence, not a rule.
- The encrypted `assets` field decrypts to JavaScript, not a resource list. It has to be executed
  by the page. Do not try to statically parse it.
- Requests may be absent from the Network panel and from `performance` because the page writes them
  into CacheStorage itself. A registered-then-failed Service Worker (`regs: []`) does not mean the
  cache is inactive; check `caches.keys()` instead.

### The URL rule

```
url = baseUrl + md5Map[key][1] + "." + md5Map[key][0] + extension
```

Both values come from the manifest, so nothing needs guessing: the extension is the one in the
`md5Map` key, and `baseUrl` is the one on `bundleInfo`. Two real traps remain:

| Trap | Symptom | Fix |
| --- | --- | --- |
| **Language redirection** | keys without a locale segment 404 | Insert the current language directory before the basename: `shell-game-res/locale/locale.json` → `shell-game-res/locale/zh/locale.json`. 20 keys on one game were affected; 19/20 returned 200 after redirection, the 20th is genuinely unpublished. |
| **Wrong base** | everything 404s | Take `baseUrl` from `bundleInfo` after the bundle code runs, not from the request paths you saw. |

**Do not reimplement this rule.** Call the page's own resolver:

```js
const Ki = shell.context.manager.Ki, rm = shell.context.resource.manager;
for (const id in Ki) {
  const r = rm._resources[id];
  if (!r || !r.md5Map) continue;
  const bi = Ki[id].bundleInfo;
  for (const key of Object.keys(r.md5Map)) rm.resolveUrl(key, bi);
}
```

Rewriting it from `md5Map` alone reproduced the page's output on 823 of 843 keys and got all 20
remaining ones wrong — every one of those was a language redirection. The resolver is the only
authority.

Note `rm.resolveUrl` lives on the resource manager singleton, not on each `_resources` entry.

Do not treat `extConfig` (e.g. `{"png":["webp","jpg"], "jpg":["webp"]}`) as a list of URLs to
probe. It declares client-side format fallback; the CDN does not necessarily host those variants.
On a live game every `.webp` guess 404'd while the manifest's own `.jpg` returned 200, so probing
formats only manufactures failures. Download the resolved URL.

### Enumerating completely

Iterate every module in `Ki` (the bundle map) and every `md5Map` key inside it, resolving each
through `resolveUrl`. That is the manifest closure — independent of which screen the player
reached, so unfired UI branches are still covered.

## 404 triage

A 404 almost never proves your URL was built wrongly. The manifest lists keys the server publishes
conditionally, so classify before touching anything. Measured on one PG shell game: 1016 resolved
URLs, 266 already present, 750 404, and **zero** misses on the selected language.

| Bucket | Meaning | Action |
| --- | --- | --- |
| `notFoundOtherLocale` (685) | key carries a language segment other than the player's (`shell-res/fi/*`, `shell-res/land-uz/*`) | none — server-side publishing policy |
| `notFoundNoLocale` (65) | no locale segment at all: `.css`, `.js.map`, `favicon.ico`, `shell-game-res/splash/*`, `paytable-rules/*` | none — source files and per-build art the CDN does not host |
| `notFoundCurrentLocale` (0) | key carries the player's own language | **inspect** — this is the only bucket that indicts the exporter |

The exporter's exit code follows the same rule: fail on transport errors or a gap in the cache
sample, not on 404 count. Gate on `notFoundCurrentLocale == 0` instead. Before that split was in
place a raw `notFoundUnexpected: 65` looked like 65 construction bugs; every one of them was a
`land-<lang>` directory or an unpublished source file.

Also: a bare `000` from `curl` is often HTTP/2 framing noise (`Error in the HTTP2 framing layer`),
not a missing file. Re-test with `--http1.1` or Python `urllib` before recording a failure. Once,
all 20 "connection failures" were 200 on retry.

Related trap: `extConfig` (`{"png":["webp","jpg"]}`) declares client-side fallback, not hosted
variants. Every guessed `.webp` 404'd while the manifest's own `.jpg` returned 200.

## Verifying completeness

Use the page's own cache as the golden sample — those URLs are proof the server published them:

```js
const names = await caches.keys();             // e.g. FCGame/<gameId>, FCShared, FCEntry
const cached = [];
for (const n of names) for (const req of await (await caches.open(n)).keys()) cached.push(req.url);
```

Then assert every cached URL exists locally after download. That catches decoding and redirection
mistakes that a manifest-only check cannot.

Additional checks worth running:

- Count `performance.getEntriesByType("resource")` by directory. An early snapshot badly
  under-counts (166 assets mid-load vs 250 after) — do not treat the first sample as the total.
- Require each downloaded file to be non-empty and to have transferred fully; an HTTP 200 with a
  truncated body is not a download.
- Keep the enum output (`urls.json`) beside the files so a later run can diff the closure instead
  of re-enumerating.

## Notes

- Keep the browser-driven path: resolve URLs in the live page, then fetch. Guessing CDN paths is
  how the 404s above happen.
- Reuse the existing authenticated session. These URLs usually carry a `userToken`; a stale token
  shows up as a page that loads assets forever and never starts, not as 404s.
- Run headed (`playwright-cli open --headed --browser chrome`). Headless sessions get flagged by
  device checks and stall before the game frame initializes.
- A long `page.evaluate` on a busy page can trip the 30s `run-code` timeout. Probe with a short
  script first (`document.readyState`, frame URLs) before running the heavy enumeration, so a
  timeout is not mistaken for a broken page.
- Per-frame `page.evaluate` calls are cheap; enumerating 843 keys plus variants is not. Budget a
  single call for the whole enumeration and serialize its result.
- The browser exporter is for requested/manifest coverage. For protocol-level work, capture the
  WebSocket frames separately; resources alone will not reproduce gameplay.
