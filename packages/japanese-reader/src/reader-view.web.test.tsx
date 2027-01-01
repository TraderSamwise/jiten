// @vitest-environment jsdom

/** The page of a book in the website's frame: what it can tell the app around it. */
import { render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  StyleSheet: { create: (styles: object) => styles },
}));
vi.stubGlobal("React", await import("react"));
const { ReaderView } = await import("./reader-view.web");

afterEach(() => vi.unstubAllGlobals());

it("passes on messages and what the content policy refuses, before any other script runs", () => {
  const { container } = render(
    <ReaderView html="<html><head><script>other</script></head></html>" onMessage={() => {}} />,
  );
  const page = new DOMParser().parseFromString(
    container.querySelector("iframe")!.getAttribute("srcdoc")!,
    "text/html",
  );
  const [shim, other] = page.querySelectorAll("script");
  expect(other.textContent).toBe("other");

  /** jsdom knows no such event. */
  class Violation extends Event {
    readonly blockedURI: string;
    constructor(type: string, init: EventInit & { blockedURI: string }) {
      super(type, init);
      this.blockedURI = init.blockedURI;
    }
  }
  const parent = { postMessage: vi.fn(), document: new EventTarget() };
  const own = { parent } as { parent: typeof parent; ReactNativeWebView?: typeof parent };
  const ownDocument = new EventTarget();
  new Function("window", "document", "SecurityPolicyViolationEvent", shim.textContent!)(
    own,
    ownDocument,
    Violation,
  );
  own.ReactNativeWebView!.postMessage("ready");
  expect(parent.postMessage).toHaveBeenCalledWith("ready", "*");

  const heard = vi.fn();
  parent.document.addEventListener("securitypolicyviolation", heard);
  ownDocument.dispatchEvent(
    new Violation("securitypolicyviolation", { blockedURI: "inline", bubbles: true }),
  );
  // It has to rise to the window, where the app listens.
  expect(heard).toHaveBeenCalledWith(
    expect.objectContaining({ blockedURI: "inline", bubbles: true }),
  );
});
