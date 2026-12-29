/** About how many characters a piece has, unless a single item is longer. */
export const PIECE_LENGTH = 1_000_000;

/**
 * `JSON.stringify(value)` in pieces, since a large collection as one string takes more memory
 * than a phone may have. An item of an array is never divided.
 */
export function* jsonPieces(value: object): Generator<string> {
  let parts: string[] = [];
  let length = 0;
  for (const part of jsonParts(value)) {
    parts.push(part);
    length += part.length;
    if (length < PIECE_LENGTH) continue;
    yield parts.join("");
    parts = [];
    length = 0;
  }
  if (length > 0) yield parts.join("");
}

function* jsonParts(value: unknown): Generator<string> {
  if (Array.isArray(value)) {
    yield "[";
    for (const [i, item] of value.entries())
      yield `${i > 0 ? "," : ""}${JSON.stringify(item) ?? "null"}`;
    yield "]";
  } else if (typeof value === "object" && value !== null) {
    yield "{";
    let isFirst = true;
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      yield `${isFirst ? "" : ","}${JSON.stringify(key)}:`;
      yield* jsonParts(item);
      isFirst = false;
    }
    yield "}";
  } else {
    yield JSON.stringify(value);
  }
}
