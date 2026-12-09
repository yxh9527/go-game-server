// Enumerates every resource URL a PG shell game can resolve, and nothing else.
//
//   playwright-cli --raw run-code --filename=collect_shell_urls.js
//
// Cocos Creator bundles are not handled here: export_current_tab.mjs already drives the engine's
// own loader and covers those. This script exists because a PG shell resolves paths through
// shell.context.resource.manager, which the Cocos API never sees.
//
// URLs are taken verbatim from the page's resolver. Path, extension and language directory all
// come out of it; nothing here probes or substitutes extensions.

async page => {
  const probe = async frame => {
    try {
      return await frame.evaluate(() => ({
        href: location.href,
        hasShell: typeof shell !== "undefined" && !!(shell.context && shell.context.manager),
        ccVersion: typeof cc !== "undefined" && cc.ENGINE_VERSION ? String(cc.ENGINE_VERSION) : null,
      }));
    } catch {
      return null;
    }
  };

  const probes = [];
  for (const frame of page.frames()) {
    const info = await probe(frame);
    if (info) probes.push({ frame, info });
  }

  // A page can stack a lobby, a Cocos wrapper and the game itself. The wrapper has `cc` but no
  // shell; only the frame holding the resource manager can enumerate anything.
  const hit = probes.find(p => p.info.hasShell);
  if (!hit) {
    throw new Error(`No PG shell runtime found. Frames: ${JSON.stringify(probes.map(p => p.info))}`);
  }

  const shell = await hit.frame.evaluate(() => {
    const rm = shell.context.resource.manager;
    const Ki = shell.context.manager.Ki;
    const modules = [];
    const urls = [];
    const errors = [];
    for (const id in Ki) {
      const res = rm._resources[id];
      const bundleInfo = Ki[id].bundleInfo;
      const name = bundleInfo && bundleInfo.name;
      if (!res || !res.md5Map) {
        modules.push({ id: Number(id), name, base: bundleInfo && bundleInfo.baseUrl, keys: 0 });
        continue;
      }
      const keys = Object.keys(res.md5Map);
      for (const key of keys) {
        let url;
        try {
          // Always ask the page. Rebuilding the rule from md5Map alone misses the
          // language-directory redirection that affects a small but real subset of keys.
          url = rm.resolveUrl(key, bundleInfo);
        } catch (e) {
          errors.push(`${key}: ${e}`);
          continue;
        }
        urls.push({ url, module: name, key });
      }
      modules.push({
        id: Number(id),
        name,
        base: bundleInfo && bundleInfo.baseUrl,
        keys: keys.length,
      });
    }
    const locale = (typeof shell !== "undefined" && shell.I18n && shell.I18n.currentLocale)
      || rm.currentLocale
      || null;
    return { modules, urls, errors, locale };
  });

  // The page writes payloads into its own CacheStorage. Those URLs are proof the server
  // published them, so they double as the completeness sample for a later verification pass.
  let cacheUrls = [];
  try {
    cacheUrls = await page.evaluate(async () => {
      if (typeof caches === "undefined") return [];
      const out = [];
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) out.push(request.url);
      }
      return out;
    });
  } catch {
    cacheUrls = [];
  }

  const seen = new Set();
  const urls = shell.urls.filter(item => {
    if (seen.has(item.url)) return false;
    seen.add(item.url);
    return true;
  });

  return {
    capturedAt: new Date().toISOString(),
    frames: probes.map(p => p.info),
    locale: shell.locale,
    modules: shell.modules,
    urls,
    errors: shell.errors,
    cacheUrls,
    counts: {
      urls: urls.length,
      keys: shell.urls.length,
      modules: shell.modules.length,
      errors: shell.errors.length,
      cacheUrls: cacheUrls.length,
    },
  };
}
