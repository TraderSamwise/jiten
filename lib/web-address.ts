/** The address, if it is one of the web. Only those of articles are kept and opened. */
export function webAddress(address: string | null | undefined): string | null {
  try {
    return address && /^https?:$/.test(new URL(address).protocol) ? address : null;
  } catch {
    return null;
  }
}

/**
 * Whether it is plain http to a device nearby, or to this one. That is all iOS lets the app load
 * without https, and nothing that a page on the web has to lead to.
 */
export function isNearby(address: string): boolean {
  const host = /^http:\/\/(?:[^/?#]*@)?(\[[^\]]*\]|[^/:?#]*)/i.exec(address)?.[1];
  return host !== undefined && /^(?:\[.*|[\d.]+|[^.]*\.?|.*\.local\.?)$/i.test(host);
}

/** The same for a question to the user. Any letter that could pass for another is spelled out. */
export const plainSiteOf = (address: string) =>
  siteOf(address)?.replace(
    /[^\x21-\x7e]/g,
    (letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, "0")}`,
  ) ?? null;

/** The name of the site, as `example.com`, or null without an address of the web. */
export function siteOf(address: string | null | undefined): string | null {
  const known = webAddress(address);
  return known && new URL(known).hostname.replace(/^www\./, "");
}
