/** "1 stroke", "2 strokes". */
export function strokeCountLabel(count: number): string {
  return `${count} ${count === 1 ? "stroke" : "strokes"}`;
}
