import { vi } from "vitest";

/**
 * An XMLHttpRequest that gets its answer from the `fetch` a test stubs: enough of
 * one for lib/download.ts, so that a test can say what a site sends, and when.
 * As on iOS and Android, only `progress` tells of each part that comes in.
 */
export class XhrOverFetch {
  readyState = 0;
  status = 0;
  response: ArrayBuffer | null = null;
  responseType = "";
  onreadystatechange: (() => void) | null = null;
  onprogress: (() => void) | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  private url = "";
  private aborted = false;
  private headers = new Headers();

  open(_method: string, url: string) {
    this.url = url;
    this.become(1);
  }

  send() {
    this.run().catch(() => this.finish(() => this.onerror?.()));
  }

  abort() {
    this.finish(() => {});
    this.aborted = true;
  }

  getResponseHeader(name: string) {
    return this.headers.get(name);
  }

  private become(state: number) {
    if (this.aborted) return;
    this.readyState = state;
    this.onreadystatechange?.();
  }

  private finish(tell: () => void) {
    if (this.aborted) return;
    this.become(4);
    tell();
  }

  private async run() {
    const answer = await fetch(this.url);
    this.status = answer.status;
    this.headers = answer.headers;
    this.become(2);
    this.become(3);
    const chunks: Uint8Array[] = [];
    const reader = answer.body?.getReader();
    for (;;) {
      const { done, value } = (await reader?.read()) ?? { done: true };
      if (done || !value) break;
      chunks.push(value);
      if (!this.aborted) this.onprogress?.();
    }
    this.response = await new Blob(chunks as BlobPart[]).arrayBuffer();
    this.finish(() => this.onload?.());
  }
}

/** Kept until `vi.unstubAllGlobals()`. */
export const stubXhr = () => vi.stubGlobal("XMLHttpRequest", XhrOverFetch);
