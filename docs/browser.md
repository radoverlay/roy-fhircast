# Browser access to loopback

How a browser page reaches the hub at `127.0.0.1`.
This is not part of the [protocol](../spec/protocol.md), and it will change as browsers do.
The client follows these rules, so a subscriber that uses it need only start the first connection from a click.

Much of this page is not yet observed.
[What has been observed](#what-has-been-observed) is the short list of what was seen in a real browser, and everything else comes from the browsers' documentation.

## Rules

| Topic                  | Rule                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Address                | Use the literal `127.0.0.1`, never `localhost`.                                                                                                                    |
| Chrome and Edge        | A public page that calls loopback triggers a one-time permission prompt. Fetch has been gated since Chrome 142 and WebSocket since 147.                            |
| First call             | Make it a `fetch` from a click, in a window, not in a worker and not on page load. Open the socket after it succeeds.                                              |
| Fetch option           | Pass `targetAddressSpace: "loopback"` only when `Request.prototype` supports it, and retry without it on a `TypeError`.                                            |
| Permission state       | Query `loopback-network` only, inside try and catch, treating failure as `prompt`. Never query `local-network-access`, which crashes older Chrome.                 |
| Telling failures apart | The browser gives the same error for a denied permission and for Roy not running. With the permission `denied` it is the permission, and with `granted` it is Roy. |
| A page on loopback     | A page at `http://localhost` or `http://127.0.0.1` needs no permission, and the client takes it as granted there.                                                  |
| Iframe                 | A cross-origin iframe needs `allow="loopback-network"` from the page that embeds it.                                                                               |
| Managed browsers       | The Chrome and Edge policy `LoopbackNetworkAllowedForUrls` grants the permission in advance.                                                                       |
| Firefox                | Has an equivalent prompt. Expected to work.                                                                                                                        |
| Safari                 | Blocks loopback from secure pages. Unsupported.                                                                                                                    |
| Secure context         | The client stores its key with Web Crypto, which needs a secure context. A public HTTPS page and a local `http://localhost` page both qualify.                     |

The hub must run on the machine that the browser runs on.
With a remote development machine, a container or WSL, forward port 44769 to where the hub runs.
A browser on another device, such as a phone or a remote desktop session, cannot reach it.

A subscriber inside a frame of another application has three more things to know.

- The embedding page must delegate the permission, with `allow="loopback-network"` on the `<iframe>`, when the frame's origin differs from its own.
- The hub sees the frame's own origin, which is the one that has to be on the list of [allowed origins](client.md#allowed-origins) and that Roy's pairing prompt names.
- A browser that partitions the storage of a third-party frame keeps the pairing per embedding site.
  A sandboxed frame without `allow-same-origin` has no storage at all, so it would pair on every load.

## What has been observed

Only the following has been seen in a real browser: Chrome 158 on Windows, with the [example page](../example/README.md) at `http://localhost:8000` and at `http://127.0.0.1:8000`, and the stand-in hub.

- The first connection, from a click, showed no permission prompt.
  A query for `loopback-network` gave `prompt` before and after it, which is why the client takes the permission as granted for a page on loopback.
- `Request.prototype` had `targetAddressSpace`, and requests that passed `targetAddressSpace: "loopback"` were answered.
- The browser sent a CORS preflight before each `POST`, and before the `GET` that carries the token.
- The WebSocket opened at the address the hub gave.
- The key came back from IndexedDB after a reload, and the page started a session under it with no new pairing.
  The stored key was not extractable, and an attempt to export it was refused.
- With the hub stopped, a page load ended in `unreachable`.
  With the hub stopped while the page was connected, the client stayed in `reconnecting` and connected again once the hub was back.
  A hub that came back with a new topic got the open report again, with the status and the text that the page had stored.
- The page at `http://127.0.0.1:8000` behaved as the one at `http://localhost:8000` did, and made a pairing of its own.
- A second tab of the same origin started its session under the pairing of the first, with no prompt in Roy.
  It was refused the subscription twice, half a second apart, and showed `linked-elsewhere`, and the first tab stayed connected.
- A click on "Link this window" in the second tab connected it, and the first tab showed `stopped` with `replaced` and stayed so.
  The same click in the first tab took the link back, and its case was open at Roy again.
- Ten reloads in a row of the tab that held the link each connected again with no takeover, and the case on screen was open at Roy again each time.
  The hub saw the old socket close before the new page asked for its session every time, so no subscribe request of a reloaded page was refused.
- A window that the linked page opened with `window.open` held a copy of the opener's `sessionStorage`, with the id of its open event.
  It was refused twice and showed `linked-elsewhere`, and the opener stayed connected with its report.
  A click on "Link this window" there took the link without the opener's report.
- After the hub forgot the pairing, both a connected page and a page that loaded ended in `pairing-needed` with `not-recognized`, and sent no pairing request until a click.
- After a reload the tab found its open event id in `sessionStorage`, and a draft and a sign that the hub sent right behind the socket's confirmation were handled.
- The client and the example page wrote nothing to the console.

### On a public page

Seen in Chrome on Windows, with the example page at `https://radoverlay.github.io/roy-fhircast/` and the stand-in hub.

- The first click on "Connect to Roy" showed the browser's permission prompt.
  It read "radoverlay.github.io wants to: Access other apps and services on this device", with the buttons "Allow" and "Block".
- After "Allow", the page's requests reached the hub.
  The hub had been started without `--origin https://radoverlay.github.io`, so it answered them 403 and no pairing was asked for.

## Not yet observed

On a public HTTPS page, everything after the permission prompt is allowed remains untried.
So do an iframe, a managed browser, a duplicated tab, and every browser other than Chrome.

### What to observe on a public page

This is a list of what to look for with the example page [on a public page](../example/README.md#on-a-public-page) and the stand-in hub.
Each answer belongs under [what has been observed](#what-has-been-observed), with the browser and its version.

- Before the first click: does the page load without a prompt and without a request to the hub, and what does a query for `loopback-network` give?
- The first click on "Connect to Roy": does the browser show its permission prompt, and what does the prompt say?
- After the prompt is allowed: does the connection go on to Roy's pairing without a second click, and does the WebSocket open without a prompt of its own?
- A reload, and a restart of the browser: is the grant kept, does the query give `granted`, and does the page connect on load?
- The prompt denied, in a fresh profile: what does the query give, which state does the client report, and is the prompt shown again on the next click?
- The prompt dismissed without an answer: is that a denial, or is the page asked again?
- The permission reset in the site's settings: does the next click prompt again, and does a page that was connected lose its connection?
- With the hub stopped and the permission granted: does the page say "not running"?
- Edge and Firefox: the same steps, and whether the query for `loopback-network` throws in Firefox.

## References

- [Chrome local network access](https://developer.chrome.com/blog/local-network-access)
- [Web Crypto](https://w3c.github.io/webcrypto/)
