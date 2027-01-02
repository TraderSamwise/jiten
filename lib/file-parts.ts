/** What comes before the bytes in each part, at the end of an address. A browser never sends it. */
const PARTS_MARK = "#parts=";

/**
 * The website's host takes no file over 25 MiB, so larger ones lie there cut: the address
 * `x.db#parts=100` of a file with 250 bytes means `x.db.0` and `x.db.1` with 100 and `x.db.2` with
 * 50. Null for any other address, whose file is there whole.
 */
export function partsOf(
  address: string,
  sizeBytes: number,
): { url: string; sizeBytes: number }[] | null {
  const [url, bytes] = address.split(PARTS_MARK);
  if (bytes === undefined) return null;
  const partBytes = Number(bytes);
  if (!Number.isSafeInteger(partBytes) || partBytes <= 0 || !(sizeBytes > 0))
    throw new Error(`The dictionary's list does not say how ${url} is cut.`);
  return Array.from({ length: Math.ceil(sizeBytes / partBytes) }, (_, i) => ({
    url: `${url}.${i}`,
    sizeBytes: Math.min(partBytes, sizeBytes - i * partBytes),
  }));
}
