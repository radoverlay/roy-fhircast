# roy-fhircast

[Roy](https://radoverlay.com) by RadOverlay is an AI reporting assistant for radiology.

This repository links Roy to the web application that holds the report, such as a PACS, RIS or worklist.
A radiologist writes and signs the report in Roy, while that application remains the system of record.

The link implements a subset of [FHIRcast 3.0.0](https://fhircast.hl7.org/) and uses its terms.
Roy Desktop runs the hub, on the radiologist's machine.
The web application is a subscriber, and connects to the hub from the browser.

The subscriber tells Roy which report is open.
Roy sends back the report text, and the sign, preliminary, addendum and discard actions.
The subscriber stores the drafts, signs under its own session, and delivers the report.

In [IHE IRA](https://profiles.ihe.net/RAD/IRA/) terms, Roy is the Hub and the Report Creator, and the subscriber opens the report context as a Worklist Client or Image Display would.
The link follows the IRA events where practical.
It does not claim conformance to FHIRcast or IRA.

## Status

This repository is experimental, and is for developers of a subscriber who want to try the link and tell us what does not fit.
Know these limits before you start:

- Nothing here is stable: there are no releases, no package and no version numbers, and any part may change with any commit.
- The hub in Roy Desktop is not released yet, so a subscriber can only be developed against the stand-in hub in this repository.
- The client and the example page have been tried in one setup: Chrome on Windows, from a page served at `http://localhost` or `http://127.0.0.1`.
- A public HTTPS page, the browser's permission prompt that applies to it, and every other browser are untried.
- Safari blocks a secure page from reaching the hub, and is not supported.
- The stand-in hub, the example and the tests need Node 26 or later, while the client itself runs in the browser.
- The pairing design has not had an independent security review yet.

## Where to start

| Read                                          | For                                                                   |
| --------------------------------------------- | --------------------------------------------------------------------- |
| [The example page](example/README.md)         | A minimal subscriber to run and to read, in one file.                 |
| [Using the client](docs/client.md)            | The guide to the browser client in `src/client`.                      |
| [The protocol](spec/protocol.md)              | The design, the pairing and its limits, and the rules for a sign.     |
| [The scenarios](scenarios/README.md)          | The expected exchanges as JSON files, which are the precise contract. |
| [Browser access to loopback](docs/browser.md) | How a page reaches a hub on the same machine, and what is untried.    |

## Running it

Requires Node 26 or later and [pnpm](https://pnpm.io/).

```sh
pnpm install
pnpm run hub      # the stand-in hub, in one terminal
pnpm run example  # the example page at http://localhost:8000, in another
```

Click "Connect to Roy" in the page, type `approve` at the hub's prompt, and open a case.
Then type `text Some synthetic text` to send a draft, and `sign` to sign.

## Stand-in hub

`src/hub` plays Roy's side of the protocol, the hub and the report editor, so a subscriber can be developed on any OS without Roy Desktop.
It is a development tool, and keeps its state in memory.

It listens at `http://127.0.0.1:44769` and shows a prompt for driving Roy by hand.
Type `help` for the commands: send report text, sign, retry, decide a pairing, and inject failures such as a dropped socket or a Roy restart.
It prints event names, ids and statuses, and never a report, a patient or a study.

`pnpm run hub --help` lists the flags.
The ones used most:

| Flag                | Meaning                                                                    |
| ------------------- | -------------------------------------------------------------------------- |
| `--port <number>`   | Listen on another port. `0` picks a free one, which the first line names.  |
| `--origin <origin>` | Allow an origin beside `http://localhost` and `http://127.0.0.1`.          |
| `--pairing approve` | Approve every pairing, where nobody is at the prompt, as in a test job.    |
| `--scenario <name>` | Replay a [scenario](#scenarios) against the page that connects, then exit. |

The stand-in must run on the machine where the browser runs, since the page reaches it at `127.0.0.1`.
When it refuses a request with 403, it prints which header was at fault: an `Origin` that is not allowed, or a `Host` that is not the hub's address.
A browser hides that answer from the page, which only sees `unreachable`, so look at the stand-in's output first.

Tests start the same hub in process with `startHub` from `src/hub/hub.ts`, which approves every pairing by default.
The hub it gives has Roy's controls: `sendText`, `setStatus`, `retry`, the open `report`, and failures to inject under `fail`.
[Testing in Node](docs/client.md#in-node) shows it together with the client.

## Scenarios

`scenarios` holds the expected exchanges as JSON files, one per case: pairing, sessions, opening a report, drafts, signing, failures, reconnects and what each side must ignore.
The files are independent of any language, and a hub written in another language should pass them too.
[The scenario format](scenarios/README.md) describes them precisely enough to write another runner.

```sh
pnpm exec vitest run src/scenarios      # the hub and the client against every scenario
pnpm run hub --scenario 04-draft-saved  # a page against one scenario
```

## Example page

`example` holds a minimal subscriber: a tiny fake worklist in plain HTML, CSS and one script, with no framework and no bundler.
Its fake backend can be made to fail, refuse or stall, so that every path can be seen.
[The example's README](example/README.md) says how to use it, how to replay a scenario against it, and how to try it from a public HTTPS address.

## Feedback

We would like to hear from developers who try this, and from anyone who reads the protocol.
Please open an issue on this repository, and keep patient data and anything else confidential out of it.

These questions are open:

- Tabs and windows: how does your application use them, and does [one linked window at a time](docs/client.md#one-linked-window) fit it?
- Reload: is [what a reload does](docs/client.md#reload) right, and what should happen to a report whose tab was closed?
- Pairing: the [pairing design](spec/protocol.md#pairing-and-session) is waiting for an independent security review, and findings before that are welcome.
- Extension URLs: should the two FHIR extensions under a RadOverlay URL, for a [case fact](spec/protocol.md#case-facts) and for the [status event of a close](spec/protocol.md#confirming-a-status-change), be shaped differently or be replaced by something that exists?
- Drafts: how often should Roy send a draft for the subscriber to store, and what does storing one cost you?
- Versions: what do you need from the [version handshake](docs/client.md#versions-and-stability), given how long your releases stay in the field?
- Allowed origins: would a list of exact origins work for you, or does each of your sites have a hostname of its own?
- Shared machines: does any of your sites run the subscriber on a machine that several users are signed in to at once, such as a remote desktop server?

## Development

```sh
pnpm install        # also installs the Git hooks
pnpm run check      # format check and lint
pnpm run format     # format in place
pnpm run typecheck
pnpm run test
```

The tests start the stand-in hub on free loopback ports, and one of them type checks the TypeScript samples in `docs`.

## License

Copyright RadOverlay LLC.
This repository is released under a [Blue Oak Model License 1.0.0](LICENSE.md).
Contributions are accepted under this license.
