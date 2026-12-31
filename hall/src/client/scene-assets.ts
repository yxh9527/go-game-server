import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { IRouter, RequestHandler } from "express";

const compress = promisify(gzip);
const sharedBundles = [
  "resources",
  "Bairen",
  "BairenMultyBet",
  "holdemGame_zh_cn_Bairen",
  "Zjh",
  "Sgay",
  "Sss",
  "Bjk",
  "Csmj",
  "Jsmj",
  "hzxl",
];
const smallImportLimit = 2048;
const fingerprint = /^[a-f0-9-]+\.[a-f0-9]{5,}\.json$/i;

// Cocos stores sprite and scene metadata in hundreds of hashed JSON files.
// Ship the small ones together. Keep each value as source text: Cocos mutates
// its parsed arrays, so a repeated load must get a fresh copy.
async function buildMetadata(clientDir: string) {
  const entries: Record<string, string> = Object.create(null);
  let bytes = 0;
  for (const bundle of sharedBundles) {
    const dir = path.join(clientDir, "assets", bundle, "import");
    const files = (await fs.readdir(dir, { recursive: true }).catch(() => [])).sort();
    for (let i = 0; i < files.length && bytes < 2 * 1024 * 1024; i += 16) {
      await Promise.all(
        files.slice(i, i + 16).map(async (file) => {
          const parts = file.split(path.sep);
          if (parts.length !== 2 || !/^[a-f0-9]{2}$/i.test(parts[0]) || !fingerprint.test(parts[1]))
            return;
          const full = path.join(dir, file);
          const stat = await fs.lstat(full);
          if (!stat.isFile() || stat.size > smallImportLimit) return;
          const source = await fs.readFile(full, "utf8");
          entries[["assets", bundle, "import", ...parts].join("/")] = source;
          bytes += stat.size;
        }),
      );
    }
  }
  const data = Buffer.from(JSON.stringify(entries, Object.keys(entries).sort()));
  const etag = 'W/"' + createHash("sha256").update(data).digest("hex") + '"';
  return { data, etag, compressed: await compress(data, { level: 6 }) };
}

export function mountSceneAssets(app: IRouter, version: string, clientDir: string) {
  // One build per mounted version, shared by concurrent requests. A new
  // filename always misses the old pack and falls back to the original file.
  let metadata: ReturnType<typeof buildMetadata> | undefined;
  app.get(
    ["/" + version + "/scene-metadata.json", "/scene-metadata.json"],
    async (req, res, next) => {
      try {
        metadata ??= buildMetadata(clientDir);
        const { data, etag, compressed } = await metadata;
        res
          .vary("Accept-Encoding")
          .set("Cache-Control", "public, no-cache")
          .set("ETag", etag)
          .type("json");
        if (req.fresh) {
          res.status(304).end();
          return;
        }
        if (req.acceptsEncodings("gzip", "identity") === "gzip")
          res.set("Content-Encoding", "gzip").send(compressed);
        else res.send(data);
      } catch (error) {
        metadata = undefined;
        next(error);
      }
    },
  );

  // Immutable scene files that are too large for the small-file pack.
  const cache = new Map<string, Promise<Buffer>>();
  const handle: RequestHandler = async (req, res, next) => {
    const [bundle, group, file] = [req.params.bundle, req.params.group, req.params.file];
    if (
      !/^[a-zA-Z0-9_-]+$/.test(bundle) ||
      !/^[a-f0-9]{2}$/i.test(group) ||
      !fingerprint.test(file) ||
      req.headers.range
    )
      return next();
    res.vary("Accept-Encoding");
    if (req.acceptsEncodings("gzip", "identity") !== "gzip") return next();
    const full = path.join(clientDir, "assets", bundle, "import", group, file);
    try {
      let pending = cache.get(full);
      if (!pending) {
        const stat = await fs.lstat(full);
        if (stat.size <= smallImportLimit || stat.size > 2 * 1024 * 1024 || !stat.isFile()) return next();
        pending = cache.get(full);
        if (!pending) {
          if (cache.size >= 96) cache.delete(cache.keys().next().value!);
          pending = fs.readFile(full).then((bytes) => compress(bytes, { level: 3 }));
          cache.set(full, pending);
        }
      }
      const bytes = await pending;
      res
        .set("Cache-Control", "public, max-age=31536000, immutable")
        .set("Content-Encoding", "gzip")
        .type("json")
        .send(bytes);
    } catch {
      cache.delete(full);
      next();
    }
  };
  const scene = "/assets/:bundle/import/:group/:file";
  app.get(["/" + version + scene, scene], handle);
}

// This code runs only inside the web-hall iframe. It never waits for the
// optional pack. Missing, stale, malformed and external URLs use native I/O.
export const sceneMetadataLoader = [
  "var __hallSceneFiles=null;",
  "if(window.__webHallEarly&&typeof fetch==='function')",
  "fetch('./scene-metadata.json',{priority:'low'}).then(function(r){if(r.ok)return r.json()})",
  ".then(function(data){__hallSceneFiles=data}).catch(function(){});",
  "function __useHallSceneFiles(d){",
  "if(!window.__webHallEarly||!d||!d._downloaders||!d.register)return;",
  "var original=d._downloaders['.json'];if(typeof original!=='function')return;",
  "d.register('.json',function(url,opts,done){",
  "if(__hallSceneFiles&&typeof url==='string'&&typeof done==='function'){",
  "var source=__hallSceneFiles[url];",
  "if(typeof source==='string'){try{var value=JSON.parse(source);",
  "return Promise.resolve().then(function(){done(null,value)})}catch(e){}}}",
  "return original.call(this,url,opts,done)});}",
].join("");
