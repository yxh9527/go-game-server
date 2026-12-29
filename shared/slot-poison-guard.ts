import fs from "node:fs";
import path from "node:path";

const REGEX_PREFIX_KEYWORDS: Record<string, true> = {
  return: true,
  case: true,
  throw: true,
  else: true,
  do: true,
  in: true,
  of: true,
  new: true,
  delete: true,
  void: true,
  typeof: true,
  instanceof: true,
  yield: true,
  await: true,
  extends: true,
};
const REGEX_PREFIX_PUNCTUATION: Record<string, true> = {
  "": true,
  "(": true,
  ",": true,
  "=": true,
  ":": true,
  "[": true,
  "!": true,
  "&": true,
  "|": true,
  "?": true,
  "{": true,
  "}": true,
  ";": true,
  "+": true,
  "-": true,
  "*": true,
  "%": true,
  "^": true,
  "~": true,
  "<": true,
  ">": true,
};
const IDENTIFIER_CHAR = /[A-Za-z0-9_$]/;

/** 去掉 JavaScript 注释，保留字符串、模板、正则字面量；注释替换为空白以维持词法边界和 ASI 换行。 */
export function stripJsComments(source: string): string {
  let output = "";
  let previous = "";
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (char === "/" && next === "/") {
      index += 2;
      while (index < source.length && source[index] !== "\n" && source[index] !== "\r") index++;
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      let lineBreak = false;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        if (source[index] === "\n" || source[index] === "\r") lineBreak = true;
        index++;
      }
      index += 2;
      output += lineBreak ? "\n" : " ";
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      const quote = char;
      output += char;
      index++;
      while (index < source.length) {
        const current = source[index];
        output += current;
        if (current === "\\" && index + 1 < source.length) {
          output += source[index + 1];
          index += 2;
          continue;
        }
        index++;
        if (current === quote) break;
      }
      previous = quote;
      continue;
    }
    if (char === "/") {
      const startsRegex =
        previous === "" ||
        REGEX_PREFIX_PUNCTUATION[previous] === true ||
        REGEX_PREFIX_KEYWORDS[previous] === true;
      if (startsRegex) {
        output += char;
        index++;
        let inClass = false;
        let closed = false;
        while (index < source.length) {
          const current = source[index];
          if (current === "\n" || current === "\r") break;
          if (current === "\\" && index + 1 < source.length) {
            output += current + source[index + 1];
            index += 2;
            continue;
          }
          output += current;
          index++;
          if (current === "[") inClass = true;
          else if (current === "]") inClass = false;
          else if (current === "/" && !inClass) {
            closed = true;
            break;
          }
        }
        if (closed) {
          while (index < source.length && /[A-Za-z]/.test(source[index])) {
            output += source[index];
            index++;
          }
          previous = "regex";
        } else {
          previous = "/";
        }
        continue;
      }
      output += char;
      index++;
      previous = "/";
      continue;
    }
    if (IDENTIFIER_CHAR.test(char)) {
      const start = index;
      while (index < source.length && IDENTIFIER_CHAR.test(source[index])) index++;
      const token = source.slice(start, index);
      output += token;
      previous = token;
      continue;
    }
    output += char;
    if (char !== " " && char !== "\t" && char !== "\n" && char !== "\r") previous = char;
    index++;
  }
  return output;
}

const guardScripts = new Map<string, { stamp: string; script: string }>();

/** 公共防毒脚本的版本标记：公共 JS 改动后渲染缓存随之失效。 */
export function slotPoisonGuardStamp(slotsRoot: string): string {
  const stat = fs.statSync(path.join(slotsRoot, "common/slots-poison-guard.js"));
  return `${stat.mtimeMs}:${stat.size}`;
}

/** 读取公共防毒脚本并去掉注释，供渲染时内联到游戏入口。 */
export function slotPoisonGuardScript(slotsRoot: string): string {
  const file = path.join(slotsRoot, "common/slots-poison-guard.js");
  const stamp = slotPoisonGuardStamp(slotsRoot);
  const cached = guardScripts.get(file);
  if (cached?.stamp === stamp) return cached.script;
  const script = stripJsComments(fs.readFileSync(file, "utf8"));
  guardScripts.set(file, { stamp, script });
  return script;
}

/** 把去注释后的公共防毒脚本内联到游戏入口 `<head>` 开头，早于任何游戏脚本执行。 */
export function injectSlotPoisonGuard(html: string, slotsRoot: string): string {
  if (html.includes('id="slots-poison-guard"')) return html;
  const head = html.indexOf("<head>");
  if (head < 0) return html;
  const script = slotPoisonGuardScript(slotsRoot);
  const tag = `<script id="slots-poison-guard">\n${script}\n</script>`;
  return html.slice(0, head + "<head>".length) + tag + html.slice(head + "<head>".length);
}
