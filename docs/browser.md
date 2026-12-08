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
Only the following has been seen in a real browser, with the [example page](../example/README.md) at `http://localhost:8000` and the stand-in hub, in Chrome 158 on Windows.

- The first connection, from a click, showed no permission prompt.
- A query for `loopback-network` gave `prompt`, both before and after that connection.
- `Request.prototype` had `targetAddressSpace`, and requests that passed `targetAddressSpace: "loopback"` were answered.
- The browser sent a CORS preflight before each `POST`, and before the `GET` that carries the token.
- The WebSocket opened at the address the hub gave.
- The key came back from IndexedDB after a reload, and the page started a session under it with no new pairing.
  The stored key was not extractable, and an attempt to export it was refused.
- With the hub stopped, a page load ended in `unreachable`.
  With the hub stopped while the page was connected, the client stayed in `reconnecting` and connected again once the hub was back.

A public HTTPS page, the permission prompt itself, an iframe, a managed browser and every other browser remain untried.

## References

- [Chrome local network access](https://developer.chrome.com/blog/local-network-access)
- [Web Crypto](https://w3c.github.io/webcrypto/)
