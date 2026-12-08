# roy-fhircast

[Roy](https://radoverlay.com) by RadOverlay is an AI reporting assistant for radiology.

This repository is a link between Roy and the web application that holds the report, such as a PACS, RIS or worklist.
A radiologist writes and signs the report in Roy while that application remains the system of record.

The link implements a subset of [FHIRcast 3.0.0](https://fhircast.hl7.org/) and uses its terms.
Roy Desktop runs the hub, on the radiologist's machine.
The web application is a subscriber, connecting to the hub from the browser.

The subscriber tells Roy which report is open.
Roy sends back the report text, and the sign, preliminary, addendum and discard actions.
The subscriber stores the drafts, signs under its own session, and delivers the report.

In [IHE IRA](https://profiles.ihe.net/RAD/IRA/) terms, Roy is the Hub and the Report Creator, and the subscriber opens the report context as a Worklist Client or Image Display would.
The link follows the IRA events where practical.
It does not claim complete conformance to FHIRcast or IRA.

## Status

This repository is experimental.
It could become a way for other applications to integrate with Roy, but that is still to be determined.
Nothing here is stable, and any part may change.

The hub in Roy Desktop is not released yet.
Until it is, a subscriber can only be developed against the stand-in hub in this repository.

What is here, all of it a draft:

- [the protocol](spec/protocol.md), a written specification
- [a browser client](docs/client.md) for subscribers, in TypeScript under `src/client`
- [a stand-in hub](#stand-in-hub) that plays Roy's side, for developing without Roy Desktop
- [scenarios](#scenarios) that define the expected exchanges, as JSON files under `scenarios`
- [an example page](#example-page), a minimal subscriber to read and to try

The client and the example page have been tried in one browser, Chrome on Windows, from a page served at `http://localhost`.
The client has not been tried from a public HTTPS page, where the browser's permission prompt applies, or in any other browser.

## Browser client

`src/client` is the library a subscriber's page uses to speak the protocol.
It pairs with Roy, keeps the connection, announces the open report, and hands the page each draft and each sign to perform.
It has no dependencies, and is not published as a package yet.

- [Using the client](docs/client.md) is the guide for a subscriber developer.
- [Browser access to loopback](docs/browser.md) has the rules for reaching Roy from a page, which the client follows.

## Stand-in hub

`src/hub` plays Roy's side of [the protocol](spec/protocol.md), the hub and the report editor, so a subscriber can be developed on any OS without Roy Desktop.
It is a development tool, and keeps its state in memory.

```sh
pnpm run hub
```

It listens at `http://127.0.0.1:44769` and shows a prompt for driving Roy by hand.
Type `help` for the commands: send report text, sign, sign as preliminary, add an addendum, discard, retry, approve or deny a pairing, and trigger failures such as a dropped socket or a Roy restart.
It prints event names, ids and statuses, and never the contents of a message.

| Flag                          | Meaning                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| `--port <number>`             | Listen on another port. `0` picks a free one.                                        |
| `--origin <origin>`           | Allow an origin beside `http://localhost` and `http://127.0.0.1`. May be repeated.   |
| `--pairing <mode>`            | `ask` at the prompt, which is the default, or always `approve`, `deny` or `timeout`. |
| `--pairing-timeout <seconds>` | How long a pairing request waits for a decision. Defaults to 60.                     |
| `--pairings <file>`           | Keep pairings in a JSON file, so that they survive a restart of the stand-in.        |
| `--scenario <name>`           | Replay a [scenario](#scenarios) against the page that connects.                      |
| `--patience <seconds>`        | How long a replay waits for the page at each step. Defaults to 120.                  |

Tests start the same hub in process with `startHub` from `src/hub/hub.ts`, and `src/hub/testing.ts` has helpers that pair, start a session and subscribe.
The client's tests run the real client against it, with the helpers in `src/client/testing.ts`.

## Scenarios

`scenarios` holds the expected exchanges as JSON files, one per case: pairing, sessions, opening a report, drafts, signing, failures, reconnects and what each side must ignore.
The files are independent of any language, and a hub written in another language should pass them too.
[The scenario format](scenarios/README.md) describes the files precisely enough to write another runner.

The code that runs them is under `src/scenarios`.

- `hub.test.ts` plays the subscriber on the raw wire and checks the stand-in hub.
- `client.test.ts` drives the real client and checks what it puts on the wire.
- `replay.ts` lets the stand-in check a page in a browser.

```sh
pnpm exec vitest run src/scenarios      # the hub and the client against every scenario
pnpm run hub --scenario 04-draft-saved  # a page against one scenario
```

At the stand-in's prompt, `scenarios` lists the scenarios for a page and `scenario <name>` replays one.
The stand-in performs Roy's side, says what the page should do next, and reports where the page diverged from the scenario.

## Example page

`example` holds a minimal subscriber: a tiny fake worklist in plain HTML, CSS and one script, with no framework and no bundler.
It shows the whole integration in one file, and its fake backend can be made to fail, refuse or stall, so that every path can be seen.

```sh
pnpm run hub      # the stand-in hub, in one terminal
pnpm run example  # the page at http://localhost:8000, in another
```

[The example's README](example/README.md) says how to use it, and how to replay a scenario against it.

## Development

Requires Node 26 or later and [pnpm](https://pnpm.io/).

```sh
pnpm install        # also installs the Git hooks
pnpm run check      # format check and lint
pnpm run format     # format in place
pnpm run typecheck
pnpm run test
```

## License

This repository is released under a [Blue Oak Model License 1.0.0](LICENSE.md).
Contributions are accepted under this license.
