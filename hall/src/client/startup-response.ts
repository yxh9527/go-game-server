import { sceneMetadataLoader } from "./scene-assets";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { RequestHandler } from "express";

const compress = promisify(gzip);

// Only the exported web-hall iframe has the early message queue. Direct
// launches keep their original splash duration and resource limits.
export function adaptClientStartup(source: string): string {
  const timer = "const Bt=window,Wn=5e3;var Kn=0;";
  const loader =
    "cc.assetManager.downloader.maxConcurrency=8,cc.assetManager.downloader.maxRequestsPerFrame=4";
  if (
    !source.includes(timer) ||
    !source.includes(loader) ||
    !source.includes("ee<Wn?setTimeout(()=>{cc.game.run(w,f)},Wn-ee)")
  )
    return source;
  const init =
    "cc.assetManager.init({bundleVers:s.bundleVers,remoteBundles:s.remoteBundles,server:s.server});";
  const script = source.includes(init)
    ? sceneMetadataLoader +
      source.replace(init, init + "__useHallSceneFiles(cc.assetManager.downloader);")
    : source;
  return script
    .replace(timer, "const Bt=window,Wn=Bt.__webHallEarly?0:5e3;var Kn=0;")
    .replace(
      loader,
      loader +
        ",Bt.__webHallEarly&&[cc.assetManager.downloader,cc.assetManager.presets.scene," +
        "cc.assetManager.presets.bundle].forEach(p=>{p.maxConcurrency=16;p.maxRequestsPerFrame=16})",
    );
}

// Compress a static script once per file revision. Concurrent first opens
// share the same work, and in-flight requests retain their original bytes.
export function startupScript(
  file: string,
  adapt: (source: string) => string,
  cache = "public, max-age=0, must-revalidate",
): RequestHandler {
  let current:
    | {
        modified: number;
        source: Buffer;
        etag: string;
        compressed?: Promise<Buffer>;
      }
    | undefined;
  return async (req, res, next) => {
    try {
      const modified = fs.statSync(file).mtimeMs;
      if (!current || current.modified !== modified) {
        const source = Buffer.from(adapt(fs.readFileSync(file, "utf8")));
        // Weak validators describe the same JavaScript across content codings.
        const etag = 'W/"' + createHash("sha256").update(source).digest("hex") + '"';
        current = { modified, source, etag };
      }
      const revision = current;
      res.vary("Accept-Encoding").set("Cache-Control", cache).set("ETag", revision.etag).type("js");
      if (req.fresh) {
        res.status(304).end();
        return;
      }
      if (req.acceptsEncodings("gzip", "identity") === "gzip") {
        revision.compressed ??= compress(revision.source, { level: 6 });
        const data = await revision.compressed;
        res.set("Content-Encoding", "gzip").send(data);
      } else {
        res.send(revision.source);
      }
    } catch (error) {
      next(error);
    }
  };
}
