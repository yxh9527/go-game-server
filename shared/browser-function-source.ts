import { parse } from "acorn";
import type { AnyNode } from "acorn";

// These browser functions must be self-contained. tsx's keepNames transform
// adds calls to a module-scoped helper that Function#toString does not capture.
export function browserFunctionSource(fn: (...args: never[]) => unknown): string {
  const raw = Function.prototype.toString.call(fn);
  if (!raw.includes("__name(")) return raw;
  const source = `(${raw})`;

  const ranges: [number, number][] = [];
  function visit(node: AnyNode): void {
    if (
      node.type === "CallExpression" &&
      node.callee.type === "Identifier" &&
      node.callee.name === "__name" &&
      node.arguments.length === 2
    ) {
      const [value, name] = node.arguments;
      if (
        name.type === "Literal" &&
        typeof name.value === "string" &&
        (value.type === "Identifier" ||
          value.type === "FunctionExpression" ||
          value.type === "ArrowFunctionExpression")
      ) {
        ranges.push([node.start, value.start], [value.end, node.end]);
        visit(value);
        return;
      }
    }
    for (const child of Object.values(node) as unknown[]) {
      if (Array.isArray(child)) {
        for (const item of child as unknown[]) visitChild(item);
      } else visitChild(child);
    }
  }
  function visitChild(value: unknown): void {
    if (value && typeof value === "object" && "type" in value) visit(value as AnyNode);
  }
  visit(parse(source, { ecmaVersion: "latest" }));
  let result = "",
    offset = 1;
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    result += source.slice(offset, start);
    offset = end;
  }
  return result + source.slice(offset, -1);
}
