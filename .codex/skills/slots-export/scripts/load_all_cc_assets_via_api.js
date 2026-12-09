(async () => {
  function parseSettings(text) {
    const fn = new Function("window", `${text}; return window._CCSettings;`);
    return fn({});
  }

  function resolveAssetId(key, uuids) {
    return /^\d+$/.test(String(key)) ? uuids[Number(key)] : String(key);
  }

  if (!window.cc || !cc.ENGINE_VERSION || !cc.ENGINE_VERSION.startsWith("2.")) {
    throw new Error("Current page is not a Cocos Creator 2.x runtime");
  }

  performance.setResourceTimingBufferSize(10000);

  const LOAD_TIMEOUT_MS = 15000;
  const deadline = Date.now() + 300000;
  const timeLeft = () => Math.max(0, deadline - Date.now());
  const boundedFetch = url => fetch(url, {
    signal: AbortSignal.timeout(Math.max(1, Math.min(LOAD_TIMEOUT_MS, timeLeft()))),
  });

  const failed = [];
  let failedCount = 0;
  let loaded = 0;
  let tasks = [];
  const bundles = [];
  const nativeResourceUrls = new Set();
  const bundleMap = cc.assetManager?.bundles?._map;

  function collectNativeResourceUrls(value) {
    if (Array.isArray(value)) {
      for (const item of value) collectNativeResourceUrls(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    if (typeof value.nativeUrl !== "string" || !value.nativeUrl || !URL.canParse(value.nativeUrl, document.baseURI)) return;
    const url = new URL(value.nativeUrl, document.baseURI);
    if (isAssetUrl(url)) nativeResourceUrls.add(url.href);
  }

  function isAssetUrl(url) {
    return (url.protocol === "https:" || url.protocol === "http:")
      && !url.pathname.includes("/undefined")
      && !url.hostname.startsWith("api.")
      && !url.hostname.includes("googletagmanager");
  }

  if (cc.AssetLibrary && !bundleMap) {
    const baseUrl = document.baseURI;
    const myVersion = document.querySelector("meta#myVersion")?.getAttribute("value");
    if (!myVersion) {
      throw new Error("Could not find meta#myVersion on the current page");
    }

    const settingsUrl = new URL(`src/settings.js?v=${myVersion}`, baseUrl).toString();
    const response = await boundedFetch(settingsUrl);
    if (!response.ok) throw new Error(`Could not read Cocos settings (HTTP ${response.status})`);
    const settingsText = await response.text();
    const settings = parseSettings(settingsText);
    const ids = [];
    for (const section of [settings.rawAssets.assets || {}, settings.rawAssets.internal || {}]) {
      for (const key of Object.keys(section)) {
        ids.push(resolveAssetId(key, settings.uuids || []));
      }
    }
    for (const scene of settings.scenes || []) {
      if (scene && typeof scene.uuid === "string") {
        ids.push(scene.uuid);
      }
    }
    tasks = Array.from(new Set(ids)).map(id => ({ id, bundleName: null, key: id }));
  } else if (bundleMap) {
    const byKey = new Map();
    for (const [bundleName, bundle] of Object.entries(bundleMap)) {
      bundles.push(bundleName);
      const config = bundle?._config;
      const add = info => {
        if (typeof info?.uuid !== "string") return;
        const key = `${bundleName}:${info.uuid}`;
        if (byKey.has(key)) return;
        const { path, ctor } = info;
        // A path can resolve to more than one UUID (e.g. a frame and its texture).
        const loadByPath = typeof path === "string"
          && bundle.getInfoWithPath?.(path, ctor)?.uuid === info.uuid;
        byKey.set(key, { id: info.uuid, bundleName, key, path, ctor, loadByPath });
      };
      for (const infos of Object.values(config?.paths?._map ?? {})) {
        for (const info of Array.isArray(infos) ? infos : [infos]) add(info);
      }
      for (const info of Object.values(config?.scenes?._map ?? {})) add(info);
      for (const info of Object.values(config?.assetInfos?._map ?? {})) {
        const pack = info?.packs;
        if (!Array.isArray(pack) || !pack.length || typeof pack[0] !== "string") add(info);
      }
    }
    tasks = Array.from(byKey.values());
  } else {
    throw new Error(`Unsupported Cocos Creator ${cc.ENGINE_VERSION} asset API`);
  }

  let cursor = 0;
  function loadOne(task) {
    return new Promise(resolve => {
      let settled = false;
      const timeout = Math.max(1, Math.min(LOAD_TIMEOUT_MS, timeLeft()));
      const timer = setTimeout(() => finish(new Error(`timed out after ${timeout}ms`)), timeout);
      function finish(error, asset) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          failedCount += 1;
          if (failed.length < 100) {
            failed.push({ id: task.key, error: String(error?.message || error) });
          }
        } else {
          loaded += 1;
          collectNativeResourceUrls(asset);
        }
        resolve();
      }
      try {
        if (task.bundleName) {
          const request = task.loadByPath
            ? { path: task.path, type: task.ctor, bundle: task.bundleName }
            : { uuid: task.id, bundle: task.bundleName };
          // An export probes thousands of assets; don't let playback retries
          // spend the budget on the same failing URL before probing the rest.
          cc.assetManager.loadAny(request, { maxRetryCount: 0, timeout }, finish);
        } else {
          cc.AssetLibrary.loadAsset(task.id, finish);
        }
      } catch (error) {
        finish(error);
      }
    });
  }

  async function worker() {
    while (cursor < tasks.length && timeLeft() > 0) {
      await loadOne(tasks[cursor++]);
    }
  }

  await Promise.all(Array.from({ length: 4 }, () => worker()));
  for (const cachedItem of Object.values(cc.loader?._cache ?? {})) {
    collectNativeResourceUrls(cachedItem?.content);
  }
  for (const cachedAsset of Object.values(cc.assetManager?.assets?._map ?? {})) {
    collectNativeResourceUrls(cachedAsset);
  }

  const nativeResourceFailures = [];
  let nativeCursor = 0;
  const nativeUrls = Array.from(nativeResourceUrls);
  async function nativeWorker() {
    while (nativeCursor < nativeUrls.length && timeLeft() > 0) {
      const url = nativeUrls[nativeCursor++];
      try {
        const response = await boundedFetch(url);
        if (!response.ok) {
          nativeResourceFailures.push({ url, status: response.status });
        } else {
          await response.arrayBuffer();
        }
      } catch (error) {
        nativeResourceFailures.push({ url, error: String(error?.message || error) });
      }
    }
  }
  await Promise.all(Array.from({ length: 12 }, () => nativeWorker()));
  const textureIds = new Set();
  function collectTextureIds(value, key = "") {
    if (Array.isArray(value)) {
      for (const item of value) collectTextureIds(item, key);
      return;
    }
    if (value && typeof value === "object") {
      for (const [childKey, childValue] of Object.entries(value)) {
        collectTextureIds(childValue, childKey);
      }
      return;
    }
    if (key === "texture" && typeof value === "string" && /^[0-9a-f]{9}$/i.test(value)) {
      textureIds.add(value);
    }
  }

  const importUrls = Array.from(new Set(
    performance
      .getEntriesByType("resource")
      .map(resource => resource.name)
      .filter(url => /\/res\/import\/[^?]+\.json(?:\?|$)/.test(url)),
  ));
  let importsInspected = 0;
  for (const importUrl of importUrls) {
    if (!timeLeft()) break;
    importsInspected += 1;
    try {
      const importData = await boundedFetch(importUrl).then(response => response.ok ? response.json() : null);
      collectTextureIds(importData);
    } catch {
      // 导出主流程继续执行，下载器会保留已捕获的网络资源。
    }
  }

  const orphanTextureFailures = [];
  let orphanTexturesInspected = 0;
  for (const textureId of textureIds) {
    if (!timeLeft()) break;
    orphanTexturesInspected += 1;
    const rawAssetPath = `/res/raw-assets/${textureId.slice(0, 2)}/${textureId}`;
    const alreadyRequested = performance
      .getEntriesByType("resource")
      .some(resource => new URL(resource.name).pathname.startsWith(rawAssetPath));
    if (alreadyRequested) continue;

    const importUrl = importUrls[0];
    if (!importUrl) continue;
    const importPath = new URL(importUrl);
    const importMarker = "/res/import/";
    const markerIndex = importPath.pathname.indexOf(importMarker);
    if (markerIndex < 0) continue;
    const rawAssetBase = `${importPath.origin}${importPath.pathname.slice(0, markerIndex)}`;
    let loadedOrphanTexture = false;
    for (const extension of ["png", "jpg", "webp"]) {
      if (!timeLeft()) break;
      const textureUrl = `${rawAssetBase}${rawAssetPath}.${extension}`;
      try {
        const response = await boundedFetch(textureUrl);
        if (response.ok && response.headers.get("content-type")?.startsWith("image/")) {
          await response.arrayBuffer();
          loadedOrphanTexture = true;
          break;
        }
      } catch {
        // 继续尝试其他图片扩展名。
      }
    }
    if (!loadedOrphanTexture) orphanTextureFailures.push(textureId);
  }

  const resources = Array.from(new Set([
    ...performance.getEntriesByType("resource").map(resource => resource.name),
    ...nativeUrls,
  ])).filter(url => URL.canParse(url) && isAssetUrl(new URL(url)));
  return JSON.stringify({
    ccVersion: cc.ENGINE_VERSION,
    mode: bundleMap ? "bundle" : "asset-library",
    bundles,
    assetCount: tasks.length,
    attempted: cursor,
    loaded,
    failedCount,
    failed,
    nativeResourceCount: nativeUrls.length,
    nativeResourceAttempted: nativeCursor,
    nativeResourceFailures,
    importCount: importUrls.length,
    importsInspected,
    orphanTextureCount: textureIds.size,
    orphanTexturesInspected,
    orphanTextureFailures,
    resourceCount: resources.length,
    resources,
  });

})()
