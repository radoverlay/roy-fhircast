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
| Embedded in an iframe  | A cross-origin iframe needs `allow="loopback-network"` from the page that embeds it.                                                                                                                                        |
| Managed browsers       | The Chrome and Edge policy `LoopbackNetworkAllowedForUrls` grants the permission in advance.                                                                                                                                |
| Firefox                | Has an equivalent prompt. Expected to work, and untested.                                                                                                                                                                   |
| Safari                 | Blocks loopback from secure pages. Unsupported.                                                                                                                                                                             |
| Secure context         | The client stores its key with Web Crypto, which needs a secure context. A public HTTPS page and a local `http://localhost` page both qualify.                                                                              |

## References

- [Chrome local network access](https://developer.chrome.com/blog/local-network-access)
- [Web Crypto](https://w3c.github.io/webcrypto/)
