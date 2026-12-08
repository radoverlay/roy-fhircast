// Helpers for tests that run the client in Node against the stand-in hub.

import { ORIGIN } from "../hub/testing.ts";
import type { Fetch } from "./loopback.ts";

type BrowserFetch = {
  fetch: Fetch;
  /** Each call so far, as a method and a path. */
  requests: string[];
  /** May answer a call in the hub's place. */
  intercept?: (line: string) => Response | undefined;
};

/** A `fetch` that adds the `Origin` header a browser would send, which Node leaves out. */
export function browserFetch(origin = ORIGIN): BrowserFetch {
  const browser: BrowserFetch = {
    requests: [],
    async fetch(url, init = {}) {
      const line = `${init.method ?? "GET"} ${new URL(url).pathname}`;
      browser.requests.push(line);
      const headers = new Headers(init.headers);
      headers.set("Origin", origin);
      return browser.intercept?.(line) ?? fetch(url, { ...init, headers });
    },
  };
  return browser;
}
