/**
 * What a report has of something that the website's content policy (vercel.json) refuses, or would. Like the reports of
 * errors, it has nothing that tells what the user opened: no address of a page, and a host only where that is the
 * app's own choice.
 */

/** As the browser names them, and the event has one of them. */
const DIRECTIVES = [
  ...["default-src", "script-src", "script-src-elem", "script-src-attr", "style-src"],
  ...["style-src-elem", "style-src-attr", "img-src", "font-src", "media-src", "connect-src"],
  ...["worker-src", "frame-src", "child-src", "object-src", "manifest-src", "base-uri"],
  ...["form-action", "frame-ancestors"],
];
/** What stands in the place of an address. */
const NOT_ADDRESSES = ["inline", "eval", "wasm-eval", "data", "blob", "about", "filesystem"];

/** No book or article asks for these, unless in the reader. The app does, or an extension of the browser. */
const CHOSEN_BY_THE_APP = ["script-src", "script-src-elem", "worker-src", "frame-src"];
const WEBSITE = "jiten.tokyo";
/** Hosts that can be named anywhere. A book or the picture of an article can be on any other. */
const SERVICES = [
  ...[WEBSITE, "clerk.com", "clerk.accounts.dev", "cloudflare.com", "turso.io"],
  ...["sentry.io", "m3edge.workers.dev", "vercel.live", "vercel.com"],
];

type ViolationEvent = Pick<
  SecurityPolicyViolationEvent,
  "effectiveDirective" | "blockedURI" | "documentURI" | "sourceFile" | "lineNumber" | "columnNumber"
>;

export interface Violation {
  /** "connect-src refused clerk.com", and for the reader's page "img-src refused another site in the reader". */
  text: string;
  /** The app's own bundle, or a script of a service, without what follows its name. */
  source: { filename: string; lineno: number; colno: number } | null;
}

function urlOf(address: string): URL | null {
  try {
    const url = new URL(address);
    return /^(?:https?|wss?):$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

/** The service that a host belongs to. No name below it, as that of a user's database is one. */
const serviceOf = (host: string) =>
  SERVICES.find((service) => host === service || host.endsWith(`.${service}`));

/** The reader's page, which holds a book, has no address. */
const isInReader = ({ documentURI }: ViolationEvent) => !/^https?:/.test(documentURI);

function blockedOf(event: ViolationEvent): string {
  const { blockedURI, effectiveDirective } = event;
  if (NOT_ADDRESSES.includes(blockedURI)) return blockedURI;
  const host = urlOf(blockedURI)?.hostname;
  if (!host) return "something else";
  const service = serviceOf(host);
  if (service) return service;
  return !isInReader(event) && CHOSEN_BY_THE_APP.includes(effectiveDirective)
    ? host
    : "another site";
}

function sourceOf({ sourceFile, lineNumber, columnNumber }: ViolationEvent): Violation["source"] {
  const url = urlOf(sourceFile);
  const [, folder, name] = /^(.*\/)([\w.@-]{1,100}\.js)$/.exec(url?.pathname ?? "") ?? [];
  if (!url || !name) return null;
  const place = { lineno: lineNumber, colno: columnNumber };
  const [, bundle] = /-([0-9a-f]{32})\.js$/.exec(name) ?? [];
  if (bundle && folder === "/_expo/static/js/web/")
    return { filename: `app:///${bundle}.js`, ...place };
  // Any other address of the website itself is that of a page.
  const service = url.hostname === WEBSITE ? undefined : serviceOf(url.hostname);
  return service ? { filename: `${service}/${name}`, ...place } : null;
}

/** Null for what an extension of the browser does, which is none of the app's. */
export function describeViolation(event: ViolationEvent): Violation | null {
  const { effectiveDirective, blockedURI, sourceFile } = event;
  if ([blockedURI, sourceFile].some((address) => /^[a-z-]+-extension\b/.test(address))) return null;
  const directive = DIRECTIVES.includes(effectiveDirective) ? effectiveDirective : "a directive";
  const source = sourceOf(event);
  const text = `${directive} refused ${blockedOf(event)}`;
  if (isInReader(event)) return { text: `${text} in the reader`, source };
  // The app has no such script outside the reader, and an extension may put in many. With one text for all of them,
  // and no source, they are one report a day.
  if (blockedURI === "inline" && directive.startsWith("script-src") && !source)
    return { text: "script-src refused inline", source };
  return { text, source };
}
