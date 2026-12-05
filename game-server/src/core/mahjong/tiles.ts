// Tile identifiers are wire values from the original client atlas, not a wall or scoring rule.
export const FIRST_DOT = 0;
export const LAST_DOT = 8;
export const WHITE_DRAGON = 29;

export function tileRange(first: number, last: number): number[] {
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}
