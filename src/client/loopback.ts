// Reaching the hub from a page, by the rules in docs/browser.md.

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** A request got no answer: Roy is not running, or the browser blocked the call. */
export class Unreachable extends Error {}

export type LoopbackPermission = "granted" | "denied" | "prompt";

type Permissions = { query(descriptor: { name: string }): Promise<{ state: LoopbackPermission }> };

const LOCAL_PAGE = new Set(["localhost", "127.0.0.1"]);

/**
 * The browser's permission to reach loopback. `prompt` when the browser cannot say.
 * `host` is the hostname of the page.
 */
export async function loopbackPermission(
  host = typeof location === "undefined" ? "" : location.hostname,
): Promise<LoopbackPermission> {
  // A page that is itself served from loopback reaches Roy with no prompt, yet the browser
  // reports `prompt` for it, which would keep a local page from ever connecting on load.
  if (LOCAL_PAGE.has(host)) return "granted";
  try {
    // Only this name is asked for, since `local-network-access` crashes older Chrome.
    const permissions: Permissions = navigator.permissions;
    return (await permissions.query({ name: "loopback-network" })).state;
  } catch {
    return "prompt";
  }
}

const supportsAddressSpace = () =>
  typeof Request !== "undefined" && "targetAddressSpace" in Request.prototype;

/**
 * Wraps `fetch` for requests to the hub.
 * It passes `targetAddressSpace` where the browser knows it, and throws `Unreachable` when
 * a request gets no answer.
 */
export function loopbackFetch(fetchImpl: Fetch, supported = supportsAddressSpace()): Fetch {
  // Undecided until one request has shown whether the option helps or hurts.
  let option: boolean | undefined = supported ? undefined : false;

  return async (url, init) => {
    const tried = option;
    if (tried !== false) {
      const withOption: RequestInit & { targetAddressSpace: string } = {
        ...init,
        targetAddressSpace: "loopback",
      };
      try {
        const response = await fetchImpl(url, withOption);
        option = true;
        return response;
      } catch (error) {
        if (tried || !(error instanceof TypeError)) throw unreachable(error);
      }
    }
    try {
      const response = await fetchImpl(url, init);
      option = false;
      return response;
    } catch (error) {
      throw unreachable(error);
    }
  };
}

function unreachable(error: unknown) {
  return error instanceof TypeError
    ? new Unreachable("The hub did not answer.", { cause: error })
    : error;
}
