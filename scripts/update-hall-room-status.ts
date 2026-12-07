import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRoomStatusView, hallCardImagePath } from "../hall/src/room-status-view";
import { browserFunctionSource } from "../shared/browser-function-source";

const chunks = fileURLToPath(new URL("../static/hall/_next/static/chunks/", import.meta.url));
const begin = "/* GOGAME_ROOM_STATUS_START */", end = "/* GOGAME_ROOM_STATUS_END */";

function occurrences(source: string, value: string): number {
  let offset = 0, count = 0;
  for (;;) {
    const index = source.indexOf(value, offset);
    if (index < 0) return count;
    count++;
    offset = index + value.length;
  }
}

function patch(source: string, before: string, after: string, expected = 1): string {
  const installed = occurrences(source, after);
  if (installed === expected) return source;
  if (installed || occurrences(source, before) !== expected)
    throw new Error("Hall room status layout changed at: " + before);
  return source.replaceAll(before, () => after);
}

function sharedList(source: string): string {
  // All four lazy lists use the same module instance and the same display clock.
  const moduleSource = `${begin}910038:(module,exports,require)=>{
    const {jsx,jsxs}=require(7876), Status=(${browserFunctionSource(createRoomStatusView)})(require(5868));
    exports.card=(room,props,key)=>{
      props.style={position:"relative"};
      props.children.push(jsx(Status,{room},"status"));
      return jsxs("li",props,key);
    };
    exports.image=(${browserFunctionSource(hallCardImagePath)});
  },${end}`;
  const table = ".push([[3599],{";
  if (source.includes(begin) || source.includes(end)) {
    if (occurrences(source, table + begin) !== 1 || occurrences(source, end) !== 1 || source.indexOf(end) < source.indexOf(begin))
      throw new Error("Invalid installed hall status module");
    source = source.slice(0, source.indexOf(begin)) + moduleSource + source.slice(source.indexOf(end) + end.length);
  } else {
    source = patch(source, table, table + moduleSource);
  }
  return patch(source, "window.setInterval(l,5e3)", "window.setInterval(l,n>=1e3&&n<=1003?1e3:5e3)");
}

// Native webpack names in this export's four clickable hundred-room lists.
const layouts = {
  553: { factory: "553:(e,r,t)", require: "t", jsx: "n", entry: "a", room: "r" },
  2726: { factory: "2726:(e,a,r)", require: "r", jsx: "n", entry: "p", room: "e" },
  6194: { factory: "6194:(e,a,r)", require: "r", jsx: "l", entry: "p", room: "e" },
  7726: { factory: "7726:(e,l,r)", require: "r", jsx: "n", entry: "o", room: "e" },
};

function cardList(source: string, id: keyof typeof layouts): string {
  const layout = layouts[id];
  const factory = layout.factory + '=>{"use strict";';
  source = patch(source, factory, factory + `const status=${layout.require}(910038);`);
  const props = `{onClick:()=>(0,${layout.entry}.OY)(${layout.room}),children:[`;
  // Keep the opening parenthesis: minified factories use `return(0,jsx...)` without a space.
  source = patch(source, `(0,${layout.jsx}.jsxs)("li",` + props, `(status.card)(${layout.room},` + props);
  if (id !== 7726) return source;

  // Reuse the native side-by-side hands layout for the four public niuniu hands.
  source = patch(source,
    '51===e.roomType&&(e=>e?(0,n.jsx)("ul",{className:d().left51,children:["hei","hong"].map',
    '(51===e.roomType||52===e.roomType)&&((e,type)=>e?(0,n.jsx)("ul",{className:type===52?d().left52:d().left51,children:(type===52?["banker","a","b","c"]:["hei","hong"]).map');
  source = patch(source, ')(e.extendInfo),50===e.roomType', ')(e.extendInfo,e.roomType),50===e.roomType');
  return patch(source, 'src:"/l01/img/cards/small/".concat(e,".webp")', 'src:status.image(e)', 3);
}

export function installHallRoomStatus(directory = chunks): void {
  const names = fs.readdirSync(directory);
  const writes = new Map<string, string>();
  for (const id of [3599, 553, 2726, 6194, 7726] as const) {
    const pattern = new RegExp(`^${id}${id === 3599 ? "-" : "\\."}[a-f0-9]+\\.js$`);
    const candidates = names.filter((name) => pattern.test(name));
    if (candidates.length !== 1) throw new Error(`Expected one hall chunk for ${id}, found ${candidates.length}`);
    const file = path.join(directory, candidates[0]), original = fs.readFileSync(file, "utf8");
    const result = id === 3599 ? sharedList(original) : cardList(original, id);
    if (result !== original) writes.set(file, result);
  }
  // Do not touch any export until the layout of every chunk has been checked.
  for (const [file, result] of writes) fs.writeFileSync(file, result);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  installHallRoomStatus();
  console.log("Shared status view installed in all four hundred hall lists.");
}
