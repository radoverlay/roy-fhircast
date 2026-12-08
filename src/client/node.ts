// Runs the client in Node, so that a subscriber can test its own handlers without a browser.

import { memoryKeyStore } from "./keys.ts";
import type { Fetch } from "./loopback.ts";
import type { ConnectOptions } from "./types.ts";

/** What `sessionStorage` is to a tab: it outlives a reload, and no other tab sees it. */
export function memoryStorage(): NonNullable<ConnectOptions["storage"]> {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

/** A `fetch` that adds the `Origin` header a browser would send, which Node leaves out. */
export function fetchFrom(origin: string): Fetch {
  return (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Origin", origin);
    return fetch(url, { ...init, headers });
  };
}

/**
 * The options that let `connect` run in Node as a page at `origin` would in a browser.
 * Its `fetch` and `WebSocket` send the `Origin` header, which the hub requires.
 * The pairing and the tab's storage live in memory, so a second `connect` with the same options
 * is the same tab after a reload.
 * The hub must allow the origin, as the stand-in does for any `http://localhost` origin.
 */
export function nodePage(origin: string) {
  return {
    origin,
    fetch: fetchFrom(origin),
    WebSocket: class extends WebSocket {
      constructor(url: string) {
        // Node's WebSocket takes headers here, where a browser's takes protocols only.
        super(url, Object({ headers: { Origin: origin } }));
      }
    },
    keyStore: memoryKeyStore(),
    storage: memoryStorage(),
    // There is no browser to ask.
    permission: async () => "granted",
  } satisfies Partial<ConnectOptions>;
}
