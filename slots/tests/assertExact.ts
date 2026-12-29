import assert, { AssertionError } from "node:assert/strict";
import { inspect, isDeepStrictEqual } from "node:util";

/** 在断言失败后沿首个不同字段定位；不经过 JSON 序列化，保留 undefined、空洞和类型差异。 */
function difference(actual: unknown, expected: unknown, path: string): string {
  if (typeof actual === "object" && actual !== null && typeof expected === "object" && expected !== null &&
      Array.isArray(actual) === Array.isArray(expected)) {
    if (Array.isArray(actual) && Array.isArray(expected) && actual.length !== expected.length)
      return `${path}.length 实际 ${actual.length}，期望 ${expected.length}`;
    for (const key of Object.keys(actual)) {
      if (!Object.hasOwn(expected, key)) return `${path}.${key} 多余字段`;
    }
    for (const [key, value] of Object.entries(expected)) {
      const next = Array.isArray(expected) ? `${path}[${key}]` : `${path}.${key}`;
      if (!Object.hasOwn(actual, key)) return `${next} 缺少字段`;
      const received = Reflect.get(actual, key);
      if (!isDeepStrictEqual(received, value)) return difference(received, value, next);
    }
  }
  return `${path} 实际 ${inspect(actual, { depth: 0 })}，期望 ${inspect(expected, { depth: 0 })}`;
}

/** 完整回放逐行双向严格比较；失败必须能追到样本文件、sid 和具体字段。 */
export function assertExact(actual: unknown, expected: unknown, label: string): void {
  try {
    assert.deepStrictEqual(actual, expected);
  } catch (error) {
    if (!(error instanceof AssertionError)) throw error;
    throw new AssertionError({
      message: `${label} ${difference(actual, expected, "$")}\n${error.message}`,
      actual, expected, operator: "deepStrictEqual", stackStartFn: assertExact,
    });
  }
}

/** 只用于缺失前驱或独立随机演出的字段投影之前；值仍须另行严格核对。 */
export function assertSameFields(actual: unknown, expected: unknown, label: string): void {
  if (!actual || typeof actual !== "object" || Array.isArray(actual) ||
      !expected || typeof expected !== "object" || Array.isArray(expected)) {
    assert.fail(`${label} 应为两个字段对象`);
  }
  for (const key of Object.keys(actual)) {
    if (!Object.hasOwn(expected, key)) assert.fail(`${label}.${key} 多余字段`);
  }
  for (const key of Object.keys(expected)) {
    if (!Object.hasOwn(actual, key)) assert.fail(`${label}.${key} 缺少字段`);
  }
}
