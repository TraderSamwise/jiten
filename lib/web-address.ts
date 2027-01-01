/** The address, if it is one of the web. Only those of articles are kept and opened. */
export function webAddress(address: string | null | undefined): string | null {
  try {
    return address && /^https?:$/.test(new URL(address).protocol) ? address : null;
  } catch {
    return null;
  }
}

/** The name of the site, as `example.com`, or null without an address of the web. */
export function siteOf(address: string | null | undefined): string | null {
  const known = webAddress(address);
  return known && new URL(known).hostname.replace(/^www\./, "");
}
