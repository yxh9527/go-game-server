import fs from "node:fs";
import path from "node:path";
import express from "express";
import type { IRouter } from "express";

export const hallTemplatePath = "/_gogame/hall-template";

function replaceAnchor(source: string, anchor: string, replacement: string, error: string): string {
  const at = source.indexOf(anchor);
  if (at < 0 || source.indexOf(anchor, at + anchor.length) !== -1) throw new Error(error);
  return source.slice(0, at) + replacement + source.slice(at + anchor.length);
}

// Retain the exported hall's polling and iframe behavior on the response.
export function adaptRoomListRefresh(source: string): string {
  const error = "Hall room-list refresh layout changed; verify the new client before adapting it";
  // Use the export's menu/request builder: the same gameType can contain both cash and MTT tabs.
  source = replaceAnchor(source, "if((n<1e3||n>1004)&&!(0,c.ir)(n))return;",
    "if((0,d.Tx)(n,a)?.op!==38)return;", error);
  source = replaceAnchor(source, "let l=(0,d.Tx)(n,a);if(!l)return;",
    "let l=(0,d.Tx)(n,a);if(l?.op!==38)return;", error);
  return replaceAnchor(source, "(0,m.s6)(l,{gameType:n,subTypeIndex:a})",
    "(0,m.s6)(l,{gameType:n,subTypeIndex:a,silent:!0})", error);
}

export function adaptClientOrigin(source: string, origin: string): string {
  const original =
    'let l=new URL("localhost"===window.location.hostname?"https://lobby-h5.yezoc.xyz":window.location.origin),a=l.hostname.split(".");a[0]="www",l.hostname=a.join(".");let o=l.origin';
  return replaceAnchor(
    source,
    original,
    `let o=new URL(${JSON.stringify(origin).replaceAll("<", "\\u003c")}).origin`,
    "Hall iframe URL adapter does not match the current _app bundle",
  );
}

export function adaptHallBootstrap(source: string): string {
  const hydration = "y.default.hydrateRoot(b,P,{onRecoverableError:B.onRecoverableError})";
  if (!source.includes(hydration))
    throw new Error("Hall bootstrap changed; verify client rendering for direct entries");
  return source.replace(
    hydration,
    `(b.hasChildNodes()?${hydration}:(()=>{let root=y.default.createRoot(b);root.render(P);return root})())`,
  );
}

export function adaptHallGameSelection(source: string): string {
  const props = "{initialGameType:t,initialSubGameType:n}=e";
  const selection = "(0,m.Pj)(t,n))?e:";
  if (!source.includes(props) || !source.includes(selection))
    throw new Error("Hall game selection changed; verify direct room type resolution");
  return source
    .replace(props, "{initialGameType:t,initialSubGameType:n,launchRoomType}=e")
    .replace(
      selection,
      '("number"==typeof launchRoomType?(0,m.Pj)(launchRoomType,n):null)||(0,m.Pj)(t,n))?e:',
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
  mountScripts(chunks, /^main-[a-f0-9]+\.js$/, "/_next/static/chunks/", adaptHallBootstrap);
  mountScripts(chunks, /^883-[a-f0-9]+\.js$/, "/_next/static/chunks/", adaptHallGameSelection);
  mountScripts(chunks, /^434[.-][a-f0-9]+\.js$/, "/_next/static/chunks/", adaptRoomListRefresh);
  app.use("/_next", express.static(path.join(staticRoot, "hall/_next")));
  app.use("/l01", express.static(path.join(staticRoot, "hall/l01")));
}
