import fs from "node:fs";
import path from "node:path";
import express from "express";
import type { IRouter } from "express";

export const hallTemplatePath = "/_gogame/hall-template";

// Retain the exported hall's polling and iframe behavior on the response.
export function adaptRoomListRefresh(source: string): string {
  const guard = "if((t<1e3||t>1004)&&!(0,o.ir)(t))return;";
  const request = "(0,c.s6)(n,{gameType:t,subTypeIndex:a})";
  if (source.split(guard).length !== 2 || source.split(request).length !== 2) {
    throw new Error(
      "Hall room-list refresh layout changed; verify the new client before adapting it",
    );
  }
  return source
    .replace(guard, "if(Number((0,s.Tx)(t,a)?.op)!==38)return;")
    .replace(request, "(0,c.s6)(n,{gameType:t,subTypeIndex:a,silent:!0})");
}

export function adaptClientOrigin(source: string, origin: string): string {
  const original =
    'let n=new URL("localhost"===window.location.hostname?"https://lobby-h5.yezoc.xyz":window.location.origin),r=n.hostname.split(".");r[0]="www",n.hostname=r.join(".");let a=n.origin';
  if (!source.includes(original))
    throw new Error("Hall iframe URL adapter does not match the current _app bundle");
  return source.replace(
    original,
    `let n=new URL(${JSON.stringify(origin).replaceAll("<", "\\u003c")});let a=n.origin`,
  );
}

export function mountHallAssets(app: IRouter, staticRoot: string, clientOrigin?: string): void {
  const chunks = path.join(staticRoot, "hall/_next/static/chunks");
  const pages = path.join(chunks, "pages");
  function mountScripts(
    directory: string,
    pattern: RegExp,
    prefix: string,
    adapt: (source: string) => string,
  ) {
    if (!fs.existsSync(directory)) return;
    for (const name of fs.readdirSync(directory).filter((file) => pattern.test(file))) {
      const file = path.join(directory, name);
      let modified = -1;
      let adapted: string | undefined;
      app.get(prefix + name, (_req, res) => {
        const current = fs.statSync(file).mtimeMs;
        if (modified !== current) {
          adapted = adapt(fs.readFileSync(file, "utf8"));
          modified = current;
        }
        res.set("Cache-Control", "no-store").type("js").send(adapted);
      });
    }
  }
  if (clientOrigin)
    mountScripts(pages, /^_app[-.].*\.js$/, "/_next/static/chunks/pages/", (source) =>
      adaptClientOrigin(source, clientOrigin),
    );
  mountScripts(chunks, /^434[.-][a-f0-9]+\.js$/, "/_next/static/chunks/", adaptRoomListRefresh);
  app.use("/_next", express.static(path.join(staticRoot, "hall/_next")));
  app.use("/l01", express.static(path.join(staticRoot, "hall/l01")));
}
