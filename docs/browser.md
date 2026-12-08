# Browser access to loopback

This page is guidance for reaching the hub from a browser page.
It is not part of the [protocol](../spec/protocol.md), and it will change as browsers do.
The client follows these rules, so a subscriber that uses it need only start the connection from a click.

| Topic                  | Rule                                                                                                                                                                                                                        |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Addresses              | Use the literal `127.0.0.1`. Never `localhost`.                                                                                                                                                                             |
| Chrome and Edge        | A public page calling loopback triggers a one-time permission prompt. Fetch has been gated since Chrome 142 and WebSocket since 147.                                                                                        |
| First call             | Make it a `fetch` from a click, in a window, not in a worker and not on page load. Open the socket after it succeeds.                                                                                                       |
| Fetch option           | Pass `targetAddressSpace: "loopback"` only when `Request.prototype` supports it, and retry without it on a `TypeError`.                                                                                                     |
| Permission state       | Query `loopback-network` only, inside try and catch, treating failure as `prompt`. Never query `local-network-access`, which crashes older Chrome.                                                                          |
| Telling failures apart | The browser gives the same error for a denied permission and for Roy not running. Infer from the permission state: `denied` means permission or policy, `granted` means Roy is not running, and anything else means either. |
| Embedded in an iframe  | A cross-origin iframe needs `allow="loopback-network"` from the page that embeds it, as [in an iframe](#in-an-iframe) describes.                                                                                            |
| Managed browsers       | The Chrome and Edge policy `LoopbackNetworkAllowedForUrls` grants the permission in advance.                                                                                                                                |
| Firefox                | Has an equivalent prompt. Expected to work, and untested.                                                                                                                                                                   |
| Safari                 | Blocks loopback from secure pages. Unsupported.                                                                                                                                                                             |
| Secure context         | The client stores its key with Web Crypto, which needs a secure context. A public HTTPS page and a local `http://localhost` page both qualify.                                                                              |

## The hub runs beside the browser

The page reaches the hub at `127.0.0.1`, which is the machine that the browser runs on.
So Roy, or the stand-in hub, must run on that machine.
With a remote development machine, a container or WSL, forward port 44769 to where the hub runs.
A browser on another device, such as a phone or a remote desktop session, cannot reach it.

## In an iframe

A subscriber that runs inside a frame of another application can connect, with three things to know.
All three come from the browsers' documentation, and none has been tried.

- The embedding page must delegate the permission, with `allow="loopback-network"` on the `<iframe>`, when the frame's origin differs from its own.
  The frame's developer cannot do that from inside the frame.
- The hub sees the frame's own origin, and that origin is the one that has to be on the list of [allowed origins](client.md#allowed-origins) and that Roy's pairing prompt names.
  The embedding page's origin plays no part.
- A browser that partitions the storage of a third-party frame keeps the pairing per embedding site, so the same subscriber embedded in two sites pairs twice.
  A sandboxed frame without `allow-same-origin` has no storage at all: it would pair on every load, and it finds no report again after a reload.

## A page served from loopback

A development page at `http://localhost` or `http://127.0.0.1` is itself on loopback, and the client takes the permission as granted there.
The reason is in the observations below: the browser showed no prompt for such a page, and still reported the permission as `prompt`.
Without this rule a local page would never connect on page load.

## What has been observed

The rules in the table come from the browsers' documentation.
Only the following has been seen in a real browser, with the [example page](../example/README.md) at `http://localhost:8000` and at `http://127.0.0.1:8000`, and the stand-in hub, in Chrome 158 on Windows.

- The first connection, from a click, showed no permission prompt.
- A query for `loopback-network` gave `prompt`, both before and after that connection.
- `Request.prototype` had `targetAddressSpace`, and requests that passed `targetAddressSpace: "loopback"` were answered.
- The browser sent a CORS preflight before each `POST`, and before the `GET` that carries the token.
- The WebSocket opened at the address the hub gave.
- The key came back from IndexedDB after a reload, and the page started a session under it with no new pairing.
  The stored key was not extractable, and an attempt to export it was refused.
- With the hub stopped, a page load ended in `unreachable`.
  With the hub stopped while the page was connected, the client stayed in `reconnecting` and connected again once the hub was back.
  A hub that came back with a new topic got the open report again, with the status and the text that the page had stored.
- The page at `http://127.0.0.1:8000` behaved as the one at `http://localhost:8000` did: it was a secure context, it showed no prompt, and it made a pairing of its own.
- A second tab of the same origin started its session under the pairing of the first, with no prompt in Roy.
  It was refused the subscription twice, half a second apart, and showed `linked-elsewhere`, and the first tab stayed connected.
- A click on "Link this window" in the second tab connected it, and the first tab showed `stopped` with `replaced` and stayed so.
  The same click in the first tab took the link back, and its case was open at Roy again.
- Ten reloads in a row of the tab that held the link each connected again with no takeover, and the case on screen was open at Roy again each time.
  The hub saw the old socket close before the new page asked for its session every time, so no subscribe request of a reloaded page was refused.
- A window that the linked page opened with `window.open` held a copy of the opener's `sessionStorage`, with the id of its open event.
  It was refused twice and showed `linked-elsewhere`, and the opener stayed connected with its report.
  A click on "Link this window" there took the link without the opener's report: the client answered the open that the hub sent again with 202, and the opener showed `stopped` with `replaced`.
  The browser blocked a `window.open` that did not come from a click.
- After the hub forgot the pairing, both a connected page and a page that loaded ended in `pairing-needed` with `not-recognized`, and sent no pairing request until a click.
- After a reload the tab found its open event id in `sessionStorage`, and a draft and a sign that the hub sent right behind the socket's confirmation were handled.
  They reached the page about 4 ms before the open that the page published on load reached the hub.

- The client and the example page wrote nothing to the console.
  The tool that read the console does not show the browser's own lines for a failed request, so those were not checked.

A public HTTPS page, the permission prompt itself, an iframe, a managed browser and every other browser remain untried.
So do a duplicated tab and a copy of a tab that takes over as it loads, which the [guide](client.md#reload) describes.

## What to observe on a public page

None of this has been observed yet.
It is a list of what to look for, with the example page [on a public page](../example/README.md#on-a-public-page) and the stand-in hub, and each answer belongs under [what has been observed](#what-has-been-observed) with the browser and its version.

- Before the first click: does the page load without a prompt and without a request to the hub, and what does a query for `loopback-network` give?
  The page is expected to say that the browser may ask for permission.
- The first click on "Connect to Roy": does the browser show its permission prompt, and what does the prompt say?
- After the prompt is allowed: does the connection go on to Roy's pairing without a second click, and does the WebSocket open without a prompt of its own?
- A reload, and a restart of the browser: is the grant kept, does the query give `granted`, and does the page connect on load?
- The prompt denied, in a fresh profile: what does the query give, which state does the client report, and is the prompt shown again on the next click?
  The page says "the browser blocks this page from reaching Roy" for `permission-denied`, and "not running, or the browser blocked the call" for `unreachable` without a grant.
- The prompt dismissed without an answer: is that a denial, or is the page asked again?
- The permission reset in the site's settings: does the next click prompt again, and does a page that was connected lose its connection?
- With the hub stopped and the permission granted: does the page say "not running"?
- Edge: the same steps.
- Firefox: the same steps, and whether the query for `loopback-network` throws there.

## References

- [Chrome local network access](https://developer.chrome.com/blog/local-network-access)
- [Web Crypto](https://w3c.github.io/webcrypto/)
