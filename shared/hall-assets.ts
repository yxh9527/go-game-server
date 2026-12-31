import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import type { IRouter } from "express";
import { verificationLayoutSource } from "./verification-layout";
import { roundIdExpression } from "./round-label";
import { injectSlotEntry } from "./slot-entry";
import { slotPoisonGuardStamp } from "./slot-poison-guard";

function replaceAnchor(source: string, anchor: string, replacement: string, error: string): string {
  const at = source.indexOf(anchor);
  if (at < 0 || source.indexOf(anchor, at + anchor.length) !== -1) throw new Error(error);
  return source.slice(0, at) + replacement + source.slice(at + anchor.length);
}

// Retain the exported hall's polling and iframe behavior on the response.
export function adaptRoomListRefresh(source: string): string {
  // Use the same localized name and free/paid fallback as the tournament
  // detail dialog. The admin form also accepts a plain-text name.
  const titleError = "Hall tournament card layout changed";
  source = replaceAnchor(
    source,
    "let{match:l,receivedAt:n,onClick:a}=e,",
    'let{match:l,receivedAt:n,onClick:a}=e,rawName=typeof l.championshipName==="string"?l.championshipName.trim():"",' +
      'matchTitle=rawName&&!rawName.startsWith("[")?rawName:(0,j.d7)(l),',
    titleError,
  );
  source = replaceAnchor(
    source,
    '(0,t.jsxs)("h3",{children:[(0,t.jsx)("span",{children:"奖池"}),y(l.totalPot).toLocaleString("en-US")]}),',
    '(0,t.jsx)("h3",{title:matchTitle,style:{display:"block",flex:1,minWidth:0,marginRight:"2.72rem",' +
      'fontSize:".32rem",lineHeight:1.3,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"},children:matchTitle}),',
    titleError,
  );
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
  // Schedule the iframe on the next turn, after React registers the message
  // listener. The existing handshake still gates delivery of openGame.
  source = source.replace(
    '"&isWebHall=1").concat(y).concat(x))},1e3);return()=>clearTimeout(e)',
    '"&isWebHall=1").concat(y).concat(x))},0);return()=>clearTimeout(e)',
  );
  // This export owns its queue and 90-second timeout. Deliver an already
  // queued entry on the early handshake, leaving its onLoad fallback intact.
  const current = "if(12===Number(l.location))return void(0,g.N$)();";
  if (
    source.includes("if(!y){_=n,(0,d.i_)();return}") &&
    source.includes("l.postMessage(e,x),_=null,(0,d.i_)()")
  ) {
    return replaceAnchor(
      source,
      current,
      'if("webHallReady"===l.type||"webHallClientReady"===l.type){let e;try{e=new URL(n.current.src,window.location.origin).origin}catch(e){return}if(t.origin!==e)return;if("webHallReady"===l.type){y=t.source,x=e;if(_){let n={type:"openGame",value:C(_)};k(n.value),y.postMessage(n,x),_=null,(0,d.i_)()}}return}' +
        current,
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

// 本地电子在开始阶段失败时由 React 卸载并重建 iframe，避免 reload 被 beforeunload 阻塞。
function adaptSlotStartup(source: string): string {
  const error = "Hall electronic frame lifecycle changed";
  source = replaceAnchor(source, "[_,x]=(0,a.useState)(!0);",
    "[_,x]=(0,a.useState)(!0),[attempt,restart]=(0,a.useState)(0),failures=(0,a.useRef)(0);", error);
  source = replaceAnchor(source, 'let l=(0,u.Gz)();n.current=l;',
    'let l=n.current||(0,u.Gz)();n.current=l;', error);
  source = replaceAnchor(source, 'g=e=>{let t=e.data;t&&"fish-back"===t.type&&_()}',
    'g=e=>{let t=e.data;if(e.origin===location.origin&&e.source===a.contentWindow&&!r.current){if(t?.type==="slot-reopen"){failures.current=0;return restart(attempt+1)}if(t?.type==="slot-startup-failed"&&failures.current<2){failures.current++;return restart(attempt+1)}}t&&"fish-back"===t.type&&_()}', error);
  source = replaceAnchor(source, "clearTimeout(j)}},[])", "clearTimeout(j)}},[attempt])", error);
  return replaceAnchor(source, 'allowFullScreen:!0,title:"捕鱼"})',
    'allowFullScreen:!0,title:"捕鱼","data-slot-attempt":failures.current},attempt)', error);
}

export function adaptHallHoldemInsurance(source: string): string {
  // The exported room summary originally read the table total for both labels.
  source = source.replace(
    'label:"保险盈利:",value:(0,v.qO)(h.totalInsurance)',
    'label:"保险盈利:",value:(0,v.qO)(h.ownInsuranceProfit)',
  );
  // A settlement can be available before its room document. Do not turn
  // missing room values into zeroes or show an unexplained empty ranking.
  source = source
    .replace('value:(0,v.qO)(h.totalTakeIn)', 'value:h.roomSummaryPending&&h.totalTakeIn==null?"—":(0,v.qO)(h.totalTakeIn)')
    .replace('value:(0,v.qO)(h.maxBottomPool)', 'value:h.roomSummaryPending&&h.maxBottomPool==null?"—":(0,v.qO)(h.maxBottomPool)')
    .replace('}),(0,v.N_)(h,j)]}', '}),h.roomSummaryPending&&h.bigBlind==null?"—":(0,v.N_)(h,j)]}')
    .replace('}),(0,v.Wx)(h.gameTime)]}', '}),h.roomSummaryPending&&h.gameTime===0?"—":(0,v.Wx)(h.gameTime)]}')
    .replace('children:C.map((e,n)=>{var r,l,a,t;let i=(0,v.N2)(e.score)',
      'children:h.roomSummaryPending&&!C.length?(0,s.jsx)("p",{style:{padding:"0.3rem",textAlign:"center"},children:"暂未获取本桌排名，请稍后刷新"}):C.map((e,n)=>{var r,l,a,t;let i=(0,v.N2)(e.score)');
  // The Texas history row has the viewer's original insurance quote only
  // when it was actually offered. Keep it separate from the table premium.
  const row = "let{row:o,roomType:i}=e,m=(0,s.Nq)(i||19),";
  const premium = '0!==d||0!==c?(0,r.jsxs)("p",{children:[(0,r.jsxs)("span",{className:u().green,children:["投保额:"';
  if (!source.includes(row) || !source.includes(premium)) return source;
  return source.replace(
    row,
    "let{row:o,roomType:i}=e,ownerInsurePot=Number(o.insurePot)||0,m=(0,s.Nq)(i||19),",
  ).replace(
    premium,
    '0!==d||0!==c||t&&ownerInsurePot>0?(0,r.jsxs)("p",{style:t&&ownerInsurePot>0?{fontSize:".2rem",whiteSpace:"nowrap",right:".1rem",overflowX:"auto"}:void 0,children:[' +
      't&&ownerInsurePot>0?(0,r.jsxs)("span",{style:{color:"#f8c99d"},children:["保险池:",(0,j.Ov)(ownerInsurePot)]}):null,' +
      '(0,r.jsxs)("span",{className:u().green,style:{marginRight:".16rem"},children:["投保额:"',
  );
}

// The exported filenames only hash the original assets. Version both the
// loader and its lazy chunk so a cached hand list cannot keep the old label.
const handListVersion = "hand-id-2";
export function versionHallHandListLoader(html: string): string {
  return html.replace(
    /(src="\/_next\/static\/(?:chunks\/webpack-[a-f0-9]+|[\w-]+\/_buildManifest)\.js)"/g,
    '$1?v=' + handListVersion + '"',
  );
}
function versionHallHandListChunk(source: string): string {
  // Next's route loader classifies scripts by the .js suffix.
  return source.replace(
    /(static\/chunks\/2795[-.][a-f0-9]+)\.js(?=["'])/g,
    "$1." + handListVersion + ".js",
  );
}

export function adaptHallReplayRoundId(source: string): string {
  // The hand list uses the same local variable for the label and clipboard.
  // Keep currInning intact for the hand ordinal, verification and reporting.
  const handId = roundIdExpression("e.gameRoomId", "e.currInning", "e");
  source = source.replace(
    /""\.concat\((\w+)\.gameRoomId,"-"\)\.concat\(\1\.currInning\)/g,
    (_match, row: string) => roundIdExpression(row + ".gameRoomId", row + ".currInning", row),
  ).replace(
    'children:["小局ID：",e.gameRoomId,"-",e.currInning]',
    'children:["小局ID：",' + handId + ']',
  );
  // The selected review row already carries its inning, including casino 21.
  // Reports and verification still receive the original room and inning.
  const anchor = 'ew=(null==ep?void 0:ep.gameRoomId)||i.gameRoomId||""';
  return source.replace(
    anchor,
    "ew=" + roundIdExpression(
      '(null==ep?void 0:ep.gameRoomId)||i.gameRoomId||""',
      "ep&&(ep.currInning||ep.currentInningNum||ep.currentInning)",
      "ep",
    ),
  );
}

export function adaptHallUserCenterRoomInstance(source: string): string {
  const gameReplayAnchor =
    "async function p(e,n){let t=await (0,l.j6)({op:46,gameRoomId:e,inningNum:n})";
  const gameReplayReplacement =
    "async function p(e,n,r){let t=await (0,l.j6)({op:46,gameRoomId:e,inningNum:n,...r?{roomInstanceId:r}:{}})";
  if (source.includes(gameReplayAnchor))
    source = source.replace(gameReplayAnchor, gameReplayReplacement);

  // Module 1474 exports three op=52 helpers. The hundred-game helper
  // already uses argument three for request options, so append the ID.
  const detailParams = "{op:52,gameRoomId:e,currInning:n,inningNum:n}";
  const scopedParams = "{op:52,gameRoomId:e,currInning:n,inningNum:n,...instance?{roomInstanceId:instance}:{}}";
  for (const helper of ["d", "c"]) {
    source = source.replace(
      `async function ${helper}(e,n){let t=await (0,l.j6)(${detailParams})`,
      `async function ${helper}(e,n,instance){let t=await (0,l.j6)(${scopedParams})`,
    );
  }
  source = source.replace(
    `async function s(e,n,t){let r=await (0,l.j6)(${detailParams},t)`,
    `async function s(e,n,t,instance){let r=await (0,l.j6)(${scopedParams},t)`,
  );

  const handsAnchor =
    "{op:28,gameRoomId:e.gameRoomId,pageNum:e.pageNum,pageSize:a,showMe:e.showMe,sortRule:e.sortRule}";
  const handsReplacement =
    "{op:28,gameRoomId:e.gameRoomId,roomInstanceId:e.roomInstanceId,pageNum:e.pageNum,pageSize:a,showMe:e.showMe,sortRule:e.sortRule}";
  if (source.includes(handsAnchor)) source = source.replace(handsAnchor, handsReplacement);

  const selectedRoomContextAnchor =
    "let{item:n,gameType:r,onClose:l,onOpenReportHistory:a}=e,i=n.roomType||r,c=Number(n.gameRoomId),";
  const selectedRoomContextReplacement =
    "let{item:n,gameType:r,onClose:l,onOpenReportHistory:a}=e,i=n.roomType||r,c=Number(n.gameRoomId),roomInstanceId=n.roomInstanceId,";
  if (source.includes(selectedRoomContextAnchor) && !source.includes(selectedRoomContextReplacement))
    source = source.replace(selectedRoomContextAnchor, selectedRoomContextReplacement);

  const selectedRoomAnchor = "{gameRoomId:c,pageNum:e,showMe:o,sortRule:e6[m]}";
  const selectedRoomReplacement =
    "{gameRoomId:c,roomInstanceId:roomInstanceId,pageNum:e,showMe:o,sortRule:e6[m]}";
  if (source.includes(selectedRoomAnchor))
    source = source.replaceAll(selectedRoomAnchor, selectedRoomReplacement);

  source = source
    .replaceAll("(0,d.en)(r,s)", "(0,d.en)(r,s,n.roomInstanceId)")
    .replaceAll("(0,d.uT)(r,s)", "(0,d.uT)(r,s,n.roomInstanceId)")
    .replaceAll("(0,t.rV)(a,n)", "(0,t.rV)(a,n,void 0,r.roomInstanceId)")
    .replaceAll("[n.gameRoomId,n.currInning]", "[n.gameRoomId,n.currInning,n.roomInstanceId]")
    .replaceAll("[r.gameRoomId,r.currInning]", "[r.gameRoomId,r.currInning,r.roomInstanceId]");

  const gameReplayCacheKeyAnchor = 'function h(e,n){return"".concat(e,"_").concat(n)}';
  const gameReplayCacheKeyReplacement = 'function h(e,n,r){return"".concat(e,"_",r||"","_",n)}';
  if (source.includes(gameReplayCacheKeyAnchor))
    source = source.replace(gameReplayCacheKeyAnchor, gameReplayCacheKeyReplacement);
  const gameReplayCacheReadAnchor =
    "function f(e,n){let t=Number(e),r=Number(n);return t&&r&&p.get(h(t,r))||null}";
  const gameReplayCacheReadReplacement =
    "function f(e,n,r){let t=Number(e),a=Number(n);return t&&a&&p.get(h(t,a,r))||null}";
  if (source.includes(gameReplayCacheReadAnchor))
    source = source.replace(gameReplayCacheReadAnchor, gameReplayCacheReadReplacement);
  const gameReplayCacheLoadAnchor =
    "function b(e,n){let t=Number(e),r=Number(n);if(!t||!r)return Promise.resolve(null);let l=h(t,r),a=p.get(l);if(a)return Promise.resolve(a);let o=g.get(l);if(o)return o;let i=(0,m.B3)(t,r).then(e=>";
  const gameReplayCacheLoadReplacement =
    "function b(e,n,s){let t=Number(e),r=Number(n);if(!t||!r)return Promise.resolve(null);let l=h(t,r,s),a=p.get(l);if(a)return Promise.resolve(a);let o=g.get(l);if(o)return o;let i=(0,m.B3)(t,r,s).then(e=>";
  if (source.includes(gameReplayCacheLoadAnchor))
    source = source.replace(gameReplayCacheLoadAnchor, gameReplayCacheLoadReplacement);
  source = source.replaceAll(
    "f(o.gameRoomId,o.currInning)",
    "f(o.gameRoomId,o.currInning,o.roomInstanceId)",
  );
  source = source.replaceAll(
    "b(o.gameRoomId,o.currInning)",
    "b(o.gameRoomId,o.currInning,o.roomInstanceId)",
  );
  source = source.replaceAll("(0,m.B3)(n,r).then", "(0,m.B3)(n,r,t.roomInstanceId).then");
  return source;
}

export function adaptHallVerification(source: string): string {
  if (source.includes("/* GOGAME_CUT_GRID */")) return source;
  const error = "Hall verification grid layout changed";
  const groups = "if(y.has(n)){let e=new Map;K.forEach";
  const marker = "let ee=Number(f.cutCardIndex)-1;ee>=0&&ee<U.length&&(U[ee].cut=!0);";
  const start = source.indexOf(groups);
  const end = source.indexOf(marker, start);
  if (start < 0 || end < 0) throw new Error(error);
  // Keep the seat and board models in deal order. Remap their grid brackets
  // before the original renderer splits groups crossing the end of the deck.
  const draw = source.slice(start, end).replaceAll("D(U,", "markGroup(");
  const layout =
    "/* GOGAME_CUT_GRID */const grid=(" +
    verificationLayoutSource +
    ")(e,n);" +
    "if(grid.offset)U.unshift(...U.splice(-grid.offset));" +
    "const markGroup=(indices,label,plain)=>D(U,indices.map(i=>(i+grid.offset)%U.length),label,plain);";
  source = replaceAnchor(
    source,
    source.slice(start, end + marker.length),
    layout + draw + "if(grid.boundary)U[grid.boundary-1].cut=true;",
    error,
  );
  source = replaceAnchor(source, "let i=n===_.BJK?312:416", "let i=n===_.BJL?416:312", error);
  source = source.replace(
    'let D="".concat(m,"-").concat(null!=(o=null==v?void 0:v.currentInning)?o:g),R=v?',
    "let D=" + roundIdExpression("m", "v?.currentInning??g", "v") + ",R=v?",
  );
  return source.replace('children:["第",n.cardNo,"张"]', 'children:["密文第",n.cardNo,"张"]');
}

export function mountHallAssets(
  app: IRouter,
  staticRoot: string,
  clientOrigin?: string,
  dev = false,
  slotsApiOrigin?: string,
): void {
  const chunks = path.join(staticRoot, "hall/_next/static/chunks");
  const pages = path.join(chunks, "pages");
  const slotsRoot = path.join(staticRoot, "client/slots");
  const localElectronicGames = dev && fs.existsSync(slotsRoot);
  function mountScripts(
    directory: string,
    pattern: RegExp,
    prefix: string,
    adapt: (source: string) => string,
    alias?: (name: string) => string,
  ) {
    if (!fs.existsSync(directory)) return;
    for (const name of fs.readdirSync(directory).filter((file) => pattern.test(file))) {
      const file = path.join(directory, name);
      let modified = -1;
      let adapted: string | undefined;
      let etag = "";
      const routes = alias ? [prefix + name, prefix + alias(name)] : prefix + name;
      app.get(routes, (_req, res) => {
        const current = fs.statSync(file).mtimeMs;
        if (modified !== current) {
          adapted = adapt(fs.readFileSync(file, "utf8"));
          // An adaptation or origin change can change bytes under the same
          // upstream filename. Validate the served content, not just the URL.
          etag = 'W/"' + createHash("sha256").update(adapted).digest("hex") + '"';
          modified = current;
        }
        res.set("Cache-Control", "private, no-cache").set("ETag", etag).type("js").send(adapted);
      });
    }
  }
  mountScripts(pages, /^_app[-.].*\.js$/, "/_next/static/chunks/pages/", (source) => {
    source = adaptHallHoldemInsurance(source);
    source = adaptHallReplayRoundId(source);
    source = adaptHallUserCenterRoomInstance(source);
    if (!clientOrigin && !localElectronicGames) return source;
    if (clientOrigin) source = adaptClientOrigin(source, clientOrigin);
    source = adaptHallIframeStartup(source);
    return localElectronicGames ? adaptLocalElectronicGameUrl(source) : source;
  });
  mountScripts(chunks, /^webpack-[a-f0-9]+\.js$/, "/_next/static/chunks/", versionHallHandListChunk);
  const nextStatic = path.dirname(chunks);
  if (fs.existsSync(nextStatic)) {
    for (const entry of fs.readdirSync(nextStatic, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[\w-]+$/.test(entry.name)) continue;
      mountScripts(path.join(nextStatic, entry.name), /^_buildManifest\.js$/,
        `/_next/static/${entry.name}/`, versionHallHandListChunk);
    }
  }
  mountScripts(
    chunks,
    /^2795[-.][a-f0-9]+\.js$/,
    "/_next/static/chunks/",
    (source) => adaptHallUserCenterRoomInstance(adaptHallReplayRoundId(adaptHallHoldemInsurance(source))),
    (name) => name.replace(/\.js$/, "." + handListVersion + ".js"),
  );
  mountScripts(chunks, /^3835-[a-f0-9]+\.js$/, "/_next/static/chunks/", adaptHallUserCenterRoomInstance);
  mountScripts(chunks, /^main-[a-f0-9]+\.js$/, "/_next/static/chunks/", adaptHallBootstrap);
  mountScripts(chunks, /^8832-[a-f0-9]+\.js$/, "/_next/static/chunks/", adaptHallVerification);
  mountScripts(chunks, /^6912-[a-f0-9]+\.js$/, "/_next/static/chunks/", adaptHallGameSelection);
  mountScripts(chunks, /^3599-[a-f0-9]+\.js$/, "/_next/static/chunks/", adaptRoomListRefresh);
  if (localElectronicGames) {
    for (const prefix of ["", "t1/"])
      mountScripts(path.join(pages, prefix), /^fish-[a-f0-9]+\.js$/, `/_next/static/chunks/pages/${prefix}`, adaptSlotStartup);
  }
  app.use("/_next", express.static(path.join(staticRoot, "hall/_next")));
  app.use("/l01", express.static(path.join(staticRoot, "hall/l01")));
  // 原版入口、公共脚本和游戏内资源使用站点根路径。
  app.get(["/favicon/favicon.ico", "/favicon/favicon-:size.png"], (_req, res) => {
    res.sendFile(path.join(slotsRoot, "shared/go_dipai_logo.png"));
  });
  // 游戏入口渲染时注入 API 入口改写（默认同源，可由 public.slots_api_url 配置）与去注释后的
  // 公共防毒脚本；其余资源仍由 express.static 提供。
  // 开发壳的 loader、品牌补丁与启动诊断只由 cache/client-web/slots.ts 注入，不进入生产包。
  if (
    fs.existsSync(slotsRoot) &&
    fs.existsSync(path.join(slotsRoot, "common/slots-poison-guard.js"))
  ) {
    const pages = new Map<string, { stamp: string; html: string }>();
    app.get(/^(?:\/slots)?\/\d+\/index\.html$/, (req, res, next) => {
      const match = /^(?:\/slots)?\/(\d+)\/index\.html$/.exec(req.path);
      if (!match) return next();
      const file = path.join(slotsRoot, match[1], "index.html");
      if (!fs.existsSync(file)) return next();
      const stamp = `${fs.statSync(file).mtimeMs}:${slotPoisonGuardStamp(slotsRoot)}:${slotsApiOrigin ?? ""}`;
      let page = pages.get(file);
      if (!page || page.stamp !== stamp) {
        page = {
          stamp,
          html: injectSlotEntry(fs.readFileSync(file, "utf8"), slotsRoot, { apiOrigin: slotsApiOrigin }),
        };
        pages.set(file, page);
      }
      res.set("Cache-Control", "no-store").type("html").send(page.html);
    });
  }
  app.use("/slots", express.static(slotsRoot));
  app.get(
    /^\/(?:common|shared|loader|\d+)\//,
    express.static(slotsRoot, { index: false, redirect: false }),
  );
}
