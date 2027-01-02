/** The real clerk-js, as a phone has it, over a server that is made up here. */
import { vi } from "vitest";
import { Clerk } from "@clerk/clerk-js/headless";

export interface Refusal {
  status: number;
  code: string;
  long_message?: string;
  meta?: { param_name: string };
}
type Answer = Record<string, unknown>;
interface Request {
  method: string;
  path: string;
  body: Record<string, string>;
}

/** `answer` gives what a request changes of the sign-in or sign-up, or throws a `Refusal`. */
export async function startClerk(
  answer: (request: Request) => Answer,
  /** As on the website, with the check for bots that sign up. */
  { hasBotCheck = false } = {},
) {
  const server = {
    isOnline: true,
    /** Each request, as `POST /client/sign_ins`, with what was sent. */
    requests: [] as [string, Record<string, string>][],
    sessions: [] as string[],
  };
  const resources: Record<string, Answer> = {};
  let made = 0;

  const respond = (request: Request) => {
    const [, kind] = request.path.match(/^\/client\/(sign_ins|sign_ups)/) ?? [];
    const isNew = request.path === `/client/${kind}`;
    if (request.method === "GET" && !kind) {
      if (request.path === "/environment")
        return {
          auth_config: {},
          display_config: hasBotCheck
            ? {
                captcha_provider: "turnstile",
                captcha_widget_type: "smart",
                captcha_public_key: "key",
                captcha_public_key_invisible: "invisible",
              }
            : {},
          user_settings: hasBotCheck ? { sign_up: { captcha_enabled: true } } : {},
          organization_settings: {},
        };
      return { response: { object: "client", id: "client", sessions: [] } };
    }
    server.requests.push([`${request.method} ${request.path}`, request.body]);
    const change = answer(request);
    if (isNew)
      resources[kind] = { object: kind.slice(0, -1).replace("ins", "in"), id: `${kind}_${++made}` };
    Object.assign(resources[kind], change);
    const { sign_ins: sign_in, sign_ups: sign_up } = resources;
    return {
      response: resources[kind],
      client: { object: "client", id: "client", sessions: [], sign_in, sign_up },
    };
  };

  vi.stubGlobal("fetch", async (url: URL, init: RequestInit = {}) => {
    if (!server.isOnline) throw new TypeError("Network request failed");
    const { pathname, searchParams } = new URL(url);
    const request = {
      method: searchParams.get("_method") ?? init.method ?? "GET",
      path: pathname.replace("/v1", ""),
      body: Object.fromEntries(new URLSearchParams(String(init.body ?? ""))),
    };
    try {
      return Response.json(respond(request));
    } catch (refusal) {
      const { status, ...error } = refusal as Refusal;
      return Response.json({ errors: [{ message: error.code, ...error }] }, { status });
    }
  });

  // Clerk renews the session in one tab at a time. Here another tab does, as Clerk would else go on after the test,
  // when there is no window.
  if (hasBotCheck) {
    vi.stubGlobal("isSecureContext", true);
    const locks = { request: () => new Promise(() => {}) };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
  }
  // One for development looks for more of a browser than there is here.
  const clerk = new Clerk(`pk_${hasBotCheck ? "live" : "test"}_${btoa("clerk.example.test$")}`);
  await clerk.load({ standardBrowser: hasBotCheck });
  return { server, clerk };
}
