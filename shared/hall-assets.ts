import fs from "node:fs";
import path from "node:path";
import express from "express";
import type { IRouter } from "express";

export const hallTemplatePath = "/_gogame/hall-template";

// The exported slot shell builds its API host from the page origin, so a local origin never
// resolves (127.0.0.1:11042 -> https://api.0.0.1:11042). `testOnline=1` on the game URL pins
// the calls back to the deployed game API; without the flag nothing is touched.
const DEFAULT_ELEC_API_ORIGIN = "https://api.xghostx.top";

export function elecDevPatch(
  apiOrigin = process.env.GOGAME_ELEC_API_ORIGIN || DEFAULT_ELEC_API_ORIGIN,
): string {
  const origin = JSON.stringify(apiOrigin).replaceAll("<", "\\u003c");
  return `<script>(function(){
if(new URLSearchParams(location.search).get("testOnline")!=="1")return;
var API=${origin};
function fix(u){if(typeof u!=="string")return u;var m=/^https:\\/\\/api\\.[^/]+(\\/.*)?$/.exec(u);if(!m||u.indexOf(API)===0)return u;return API+(m[1]||"/");}
var open=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(){arguments[1]=fix(arguments[1]);return open.apply(this,arguments);};
if(window.fetch){var f=window.fetch.bind(window);window.fetch=function(input,init){if(typeof input==="string")input=fix(input);else if(input&&input.url){var next=fix(input.url);if(next!==input.url)input=new Request(next,input);}return f(input,init);};}
// The exported chunks re-arm \`Function("debugger;0.<random>")()\` on a timer, which stops
// DevTools on every tick. Replace the keyword with \`0\`: the built function still runs and never
// pauses. The shell's own tamper check greps a statically defined \`function(){debugger;}\`, so
// it never sees this rewrite.
var Native=Function;
var Guarded=function(){var a=[].slice.call(arguments);var s=a.length?a[a.length-1]:null;if(typeof s==="string"&&s.indexOf("debugger")!==-1)a[a.length-1]=s.replace(/debugger/g,"0");return Native.apply(null,a);};
Guarded.prototype=Native.prototype;
Object.defineProperty(Function.prototype,"constructor",{configurable:true,writable:true,value:Guarded});
window.Function=Guarded;
// The bundle reports the same failure hundreds of times; identical repeats stall DevTools.
["error","warn"].forEach(function(level){var raw=console[level].bind(console);var last="";var at=0;console[level]=function(){try{var key=[].map.call(arguments,function(v){return v instanceof Error?String(v.message):String(v)}).join(" ");var now=Date.now();if(key===last&&now-at<2000){at=now;return;}last=key;at=now;}catch(e){}return raw.apply(console,arguments);};});
// Probe sink for the locally instrumented chunks: window.__P(tag, args) keeps a hex dump of
// every call so one spin can be replayed offline. Only patched chunks call it.
window.__L=[];
window.__P=function(tag,args){try{var f=function(v){if(v&&typeof v==="object"&&typeof v.length==="number"&&typeof v[0]==="number"){var h="";for(var i=0;i<v.length;i++)h+=(v[i]<16?"0":"")+v[i].toString(16);return "u8:"+v.length+":"+h;}if(v&&v.constructor&&v.constructor.name)return v.constructor.name;return String(v).slice(0,120);};window.__L.push(tag+" "+[].map.call(args,f).join(" | "));if(window.__L.length>400)window.__L.shift();}catch(e){}};
// multi-dock polls the merchant account API; it only gets in the way when testing online.
window.__ZSG_MULTI_DOCK__=true;
// Lets the local tooling (msg-recorder history scraper) hit the same API without re-deriving it.
window.__GOGAME_ELEC_API=API;
console.log("[GOGAME-DEV] elec api",API);})();</script>
<!-- elec proto 报文记录器：只在非 jsc（本地 dev 服务）注入，生产包不请求这个文件。 -->
<script src="/shared/msg-recorder.js"></script>`;
}

function replaceAnchor(source: string, anchor: string, replacement: string, error: string): string {
  const at = source.indexOf(anchor);
  if (at < 0 || source.indexOf(anchor, at + anchor.length) !== -1) throw new Error(error);
  return source.slice(0, at) + replacement + source.slice(at + anchor.length);
}

// Retain the exported hall's polling and iframe behavior on the response.
export function adaptRoomListRefresh(source: string): string {
  const error = "Hall room-list refresh layout changed; verify the new client before adapting it";
  // Use the export's menu/request builder: the same gameType can contain both cash and MTT tabs.
  source = replaceAnchor(
    source,
    "if((n<1e3||n>1004)&&!(0,c.ir)(n))return;",
    "if((0,d.Tx)(n,a)?.op!==38)return;",
    error,
  );
  source = replaceAnchor(
    source,
    "let l=(0,d.Tx)(n,a);if(!l)return;",
    "let l=(0,d.Tx)(n,a);if(l?.op!==38)return;",
    error,
  );
  return replaceAnchor(
    source,
    "(0,m.s6)(l,{gameType:n,subTypeIndex:a})",
    "(0,m.s6)(l,{gameType:n,subTypeIndex:a,silent:!0})",
    error,
  );
}

export function adaptClientOrigin(source: string, origin: string): string {
  const layout =
    /let ([\w$]+)=new URL\("localhost"===window\.location\.hostname\?"https:\/\/lobby-h5\.yezoc\.xyz":window\.location\.origin\),([\w$]+)=\1\.hostname\.split\("\."\);\2\[0\]="www",\1\.hostname=\2\.join\("\."\);let ([\w$]+)=\1\.origin/g;
  const matches = [...source.matchAll(layout)];
  if (matches.length !== 1)
    throw new Error("Hall iframe URL adapter does not match the current _app bundle");
  const originVariable = matches[0][3];
  return source.replace(
    layout,
    `let ${originVariable}=new URL(${JSON.stringify(origin).replaceAll("<", "\\u003c")}).origin`,
  );
}

export function adaptHallIframeStartup(source: string): string {
  const error = "Hall iframe startup layout changed; verify the new client before adapting it";
  // This export owns its queue and 90-second timeout. Deliver an already
  // queued entry on the early handshake, leaving its onLoad fallback intact.
  const current = 'if(12===Number(l.location))return void(0,g.N$)();';
  if (source.includes('if(!y){_=n,(0,d.i_)();return}') &&
      source.includes('l.postMessage(e,x),_=null,(0,d.i_)()')) {
    return replaceAnchor(
      source,
      current,
      'if("webHallReady"===l.type||"webHallClientReady"===l.type){let e;try{e=new URL(n.current.src,window.location.origin).origin}catch(e){return}if(t.origin!==e)return;if("webHallReady"===l.type){y=t.source,x=e;if(_){let n={type:"openGame",value:C(_)};k(n.value),y.postMessage(n,x),_=null,(0,d.i_)()}}return}' + current,
      error,
    );
  }
  source = replaceAnchor(
    source,
    'function o(){window.$loading(!0),a(),r=window.setTimeout(()=>{r=0,window.$loading(!1),window.$toast("游戏打开超时未回应")},3e4)}',
    'function o(e=3e4){window.$loading(!0),a(),r=window.setTimeout(()=>{r=0,window.$loading(!1),window.$toast("游戏打开超时未回应")},e)}',
    error,
  );
  source = replaceAnchor(
    source,
    "if(!y){v=t,(0,s.i_)();return}",
    "if(!y){v=t,window.__gogameOpenGamePending=!0,(0,s.i_)(6e4);return}",
    error,
  );
  source = replaceAnchor(
    source,
    "T(t),y.postMessage(n,b),(0,s.i_)()",
    "window.__gogameOpenGamePending=!0,T(t),y.postMessage(n,b),(0,s.i_)(window.__gogameClientReady?3e4:6e4)",
    error,
  );
  source = replaceAnchor(
    source,
    "T(e.value),a.postMessage(e,b),v=null,(0,s.i_)()",
    "window.__gogameOpenGamePending=!0,T(e.value),a.postMessage(e,b),v=null,(0,s.i_)(window.__gogameClientReady?3e4:6e4)",
    error,
  );
  source = replaceAnchor(
    source,
    "if(12===Number(a.location))return void(0,m.N$)();",
    'if("webHallClientReady"===a.type){if(n.source!==y||n.origin!==b)return;window.__gogameClientReady=!0;if(window.__gogameOpenGamePending)(0,s.i_)();return}if("webHallReady"===a.type){try{b=new URL(t.current.src,window.location.origin).origin}catch(e){return}if(n.origin!==b)return;y=n.source;if(v){let e={type:"openGame",value:x(v)};console.log("发送postmessage",e),T(e.value),window.__gogameOpenGamePending=!0,y.postMessage(e,b),v=null,(0,s.i_)(window.__gogameClientReady?3e4:6e4)}return}if(12===Number(a.location))return void(0,m.N$)();',
    error,
  );
  return replaceAnchor(
    source,
    'if("gameLoaded"===a.type){(0,s.hs)(),I(!0)',
    'if("gameLoaded"===a.type){window.__gogameOpenGamePending=!1;(0,s.hs)(),I(!0)',
    error,
  );
}

export function adaptHallBootstrap(source: string): string {
  const hydration = "y.default.hydrateRoot(b,P,{onRecoverableError:B.onRecoverableError})";
  return replaceAnchor(
    source,
    hydration,
    `(b.hasChildNodes()?${hydration}:(()=>{let root=y.default.createRoot(b);root.render(P);return root})())`,
    "Hall bootstrap changed; verify client rendering for direct entries",
  );
}

export function adaptHallGameSelection(source: string): string {
  const error = "Hall game selection changed; verify direct room type resolution";
  source = replaceAnchor(
    source,
    "{initialGameType:t,initialSubGameType:a}=e",
    "{initialGameType:t,initialSubGameType:a,launchRoomType}=e",
    error,
  );
  return replaceAnchor(
    source,
    "(0,m.Pj)(t,a)",
    '("number"==typeof launchRoomType?(0,m.Pj)(launchRoomType,a):null)??(0,m.Pj)(t,a)',
    error,
  );
}

export function adaptLocalElectronicGameUrl(source: string): string {
  const original =
    'function d(e){if(!e||"object"!=typeof e)return"";if(e.gameUrl)return e.gameUrl;if(Array.isArray(e)){let n=e[0];return(null==n?void 0:n.gameUrl)||""}return""}';
  const local =
    'function d(e){if(!e||"object"!=typeof e)return"";let t=e=>{let n=new URL(e,location.href);n.protocol=location.protocol;n.host=location.host;n.searchParams.set("or","//"+location.host);return n.href};if(e.gameUrl)return t(e.gameUrl);if(Array.isArray(e)){let n=e[0];return(null==n?void 0:n.gameUrl)?t(n.gameUrl):""}return""}';
  return replaceAnchor(
    source,
    original,
    local,
    "Hall electronic game URL selector changed; verify local launch mapping",
  );
}

export function adaptHallReplayRoundId(source: string): string {
  // The selected review row already carries its inning, including casino 21.
  // Reports and verification still receive the original room and inning.
  const anchor = 'ew=(null==ep?void 0:ep.gameRoomId)||i.gameRoomId||""';
  return source.replace(
    anchor,
    'ew=(function(room,inning){let n=Number(inning);return room&&Number.isSafeInteger(n)&&n>0?String(room)+n:room})' +
      '((null==ep?void 0:ep.gameRoomId)||i.gameRoomId||"",ep&&(ep.currInning||ep.currentInningNum||ep.currentInning))',
  );
}

export function adaptHallUserCenterRoomInstance(source: string): string {
  const detailAnchor =
    "async function d(e,n){let t=await (0,l.j6)({op:52,gameRoomId:e,currInning:n,inningNum:n})";
  const detailReplacement =
    "async function d(e,n,r){let t=await (0,l.j6)({op:52,gameRoomId:e,currInning:n,inningNum:n,...r?{roomInstanceId:r}:{}})";
  if (source.includes(detailAnchor)) source = source.replace(detailAnchor, detailReplacement);

  const handsAnchor =
    "{op:28,gameRoomId:e.gameRoomId,pageNum:e.pageNum,pageSize:a,showMe:e.showMe,sortRule:e.sortRule}";
  const handsReplacement =
    "{op:28,gameRoomId:e.gameRoomId,roomInstanceId:e.roomInstanceId,pageNum:e.pageNum,pageSize:a,showMe:e.showMe,sortRule:e.sortRule}";
  if (source.includes(handsAnchor)) source = source.replace(handsAnchor, handsReplacement);

  const selectedRoomContextAnchor =
    "let{item:n,gameType:r,onClose:l,onOpenReportHistory:a}=e,i=n.roomType||r,c=Number(n.gameRoomId),";
  const selectedRoomContextReplacement =
    "let{item:n,gameType:r,onClose:l,onOpenReportHistory:a}=e,i=n.roomType||r,c=Number(n.gameRoomId),roomInstanceId=n.roomInstanceId,";
  if (source.includes(selectedRoomContextAnchor))
    source = source.replace(selectedRoomContextAnchor, selectedRoomContextReplacement);

  const selectedRoomAnchor = "{gameRoomId:c,pageNum:e,showMe:o,sortRule:e6[m]}";
  const selectedRoomReplacement =
    "{gameRoomId:c,roomInstanceId:roomInstanceId,pageNum:e,showMe:o,sortRule:e6[m]}";
  if (source.includes(selectedRoomAnchor))
    source = source.replace(selectedRoomAnchor, selectedRoomReplacement);

  const detailCall = "(0,d.en)(r,s)";
  if (source.includes(detailCall))
    source = source.split(detailCall).join("(0,d.en)(r,s,n.roomInstanceId)");
  return source;
}

export function mountHallAssets(
  app: IRouter,
  staticRoot: string,
  clientOrigin?: string,
  localElectronicGames = false,
): void {
  const chunks = path.join(staticRoot, "hall/_next/static/chunks");
  const pages = path.join(chunks, "pages");
  const electronicRoot = path.join(staticRoot, "client/elec");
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
  mountScripts(pages, /^_app[-.].*\.js$/, "/_next/static/chunks/pages/", (source) => {
    source = adaptHallReplayRoundId(source);
    source = adaptHallUserCenterRoomInstance(source);
    if (!clientOrigin && !(localElectronicGames && fs.existsSync(electronicRoot))) return source;
    if (clientOrigin) source = adaptClientOrigin(source, clientOrigin);
    source = adaptHallIframeStartup(source);
    return localElectronicGames ? adaptLocalElectronicGameUrl(source) : source;
  });
  mountScripts(chunks, /^2795-[a-f0-9]+\.js$/, "/_next/static/chunks/", adaptHallUserCenterRoomInstance);
  mountScripts(chunks, /^main-[a-f0-9]+\.js$/, "/_next/static/chunks/", adaptHallBootstrap);
  mountScripts(chunks, /^6912-[a-f0-9]+\.js$/, "/_next/static/chunks/", adaptHallGameSelection);
  mountScripts(chunks, /^3599-[a-f0-9]+\.js$/, "/_next/static/chunks/", adaptRoomListRefresh);
  app.use("/elec", express.static(electronicRoot));
  app.use("/_next", express.static(path.join(staticRoot, "hall/_next")));
  app.use("/l01", express.static(path.join(staticRoot, "hall/l01")));
  if (localElectronicGames && fs.existsSync(electronicRoot)) {
    const patch = elecDevPatch();
    for (const name of fs.readdirSync(electronicRoot).filter((entry) => /^\d+$/.test(entry))) {
      const dir = path.join(electronicRoot, name);
      const file = path.join(dir, "index.html");
      if (!fs.existsSync(file)) continue;
      let modified = -1;
      let patched = "";
      app.get(`/${name}/index.html`, (_req, res) => {
        const current = fs.statSync(file).mtimeMs;
        if (modified !== current) {
          patched = fs.readFileSync(file, "utf8").replace("<head>", `<head>${patch}`);
          modified = current;
        }
        res.set("Cache-Control", "no-store").type("html").send(patched);
      });
      app.use(`/${name}`, express.static(dir));
    }
    for (const name of ["common", "shared"])
      app.use(`/${name}`, express.static(path.join(electronicRoot, name)));
  }
}
