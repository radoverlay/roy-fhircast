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
It does not claim conformance to FHIRcast or IRA.

## Status

This repository is experimental.
It could become a way for other applications to integrate with Roy, but that is still to be determined.

Know these limits before you start:

- Nothing here is stable: there are no releases, no package and no version numbers, and any part may change with any commit.
- The hub in Roy Desktop is not released yet, so a subscriber can only be developed against the stand-in hub in this repository.
- The client and the example page have been tried in one setup: Chrome on Windows, from a page served at `http://localhost` or `http://127.0.0.1`.
- A public HTTPS page, the browser's permission prompt that applies to it, and every other browser are untried.
- Safari blocks a secure page from reaching the hub, and is not supported.
- The stand-in hub, the example and the tests need Node 26 or later, while the client itself runs in the browser.
- The pairing design has not had an independent security review yet.

A subscriber developer should start with [the example page](#example-page) and [the client guide](docs/client.md).
[The protocol](spec/protocol.md) is the reference behind them.

What is here, all of it a draft:

- [an example page](#example-page), a minimal subscriber to read and to try
- [a browser client](docs/client.md) for subscribers, in TypeScript under `src/client`
- [a stand-in hub](#stand-in-hub) that plays Roy's side, for developing without Roy Desktop
- [scenarios](#scenarios) that define the expected exchanges, as JSON files under `scenarios`
- [the protocol](spec/protocol.md), a written specification

## Browser client

`src/client` is the library a subscriber's page uses to speak the protocol.
It pairs with Roy, keeps the connection, announces the open report, and hands the page each draft and each sign to perform.
It has no dependencies.
It is not published as a package, and [getting the client](docs/client.md#getting-the-client) says how to take a copy meanwhile, as TypeScript or as JavaScript.

- [Using the client](docs/client.md) is the guide for a subscriber developer.
- [Browser access to loopback](docs/browser.md) has the rules for reaching Roy from a page, which the client follows.

Roy's hub answers only the origins on a list that RadOverlay manages, as [allowed origins](docs/client.md#allowed-origins) explains.

## Stand-in hub

`src/hub` plays Roy's side of [the protocol](spec/protocol.md), the hub and the report editor, so a subscriber can be developed on any OS without Roy Desktop.
It is a development tool, and keeps its state in memory.

```sh
pnpm run hub
```

It listens at `http://127.0.0.1:44769` and shows a prompt for driving Roy by hand.
Type `help` for the commands: send report text, `sign`, `preliminary`, `addendum`, `discard`, `retry`, approve, deny or `ignore` a pairing, and trigger failures such as a dropped socket or a Roy restart.
It prints event names, ids and statuses, and never a report, a patient or a study.
Of what a subscriber sends it prints only what Roy shows its user: the name that the subscriber pairs under, and the reason that it gives when an update fails.

| Flag                          | Meaning                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| `--port <number>`             | Listen on another port. `0` picks a free one, which the first line of output names.  |
| `--origin <origin>`           | Allow an origin beside `http://localhost` and `http://127.0.0.1`. May be repeated.   |
| `--pairing <mode>`            | `ask` at the prompt, which is the default, or always `approve`, `deny` or `timeout`. |
| `--pairing-timeout <seconds>` | How long a pairing request waits for a decision. Defaults to 60.                     |
| `--pairings <file>`           | Keep pairings in a JSON file, so that they survive a restart of the stand-in.        |
| `--scenario <name>`           | Replay a [scenario](#scenarios) against the page that connects, then exit.           |
| `--patience <seconds>`        | How long a replay waits for the page at each step. Defaults to 120.                  |
| `--help`                      | Show the flags.                                                                      |

Flags follow the script name directly, as in `pnpm run hub --port 0`, and a `--` before them is accepted too.
A flag that the stand-in cannot use ends it with one line and the exit code 2.

The stand-in needs no terminal.
With its input closed or not a terminal it keeps running until it is stopped, so it can run in the background of a test job.
Nobody can answer `ask` there, so pass `--pairing approve`.

When the stand-in refuses a request with 403, it prints which header was at fault: an `Origin` that is missing or not allowed, or a `Host` that is not the hub's address.
A browser hides that answer from the page, which only sees `unreachable`, so look at the stand-in's output first.
The stand-in must run on the machine where the browser runs, since the page reaches it at `127.0.0.1`.

### In a test

Tests start the same hub in process with `startHub` from `src/hub/hub.ts`.

| Option                 | Default    | Meaning                                                  |
| ---------------------- | ---------- | -------------------------------------------------------- |
| `port`                 | 44769      | `0` picks a free port, which `hub.origin` then names.    |
| `allowedOrigins`       | None       | Origins allowed beside the local ones.                   |
| `pairing`              | `approve`  | Or `ask`, `deny` or `timeout`.                           |
| `pairingTimeoutMs`     | 60 seconds | How long a pairing request waits for a decision.         |
| `pairingsFile`         | None       | A JSON file that keeps the pairings across restarts.     |
| `user`, `app`          | Made up    | Who is signed in on the Roy side, and Roy's description. |
| `answerTimeoutMs`      | 10 seconds | How long the hub waits for the answer to an event.       |
| `tokenLifetimeSeconds` | One hour   | How long a session's token lasts.                        |
| `log`                  | None       | Receives event names, ids and statuses.                  |

The two defaults for `pairing` differ on purpose.
`startHub` approves, so that a test pairs without a person, and the command line asks, so that a person sees the step that a user of Roy will see.

The hub that `startHub` resolves to has Roy's controls.

- `sendText(text)` and `setStatus(action, text)` send an update and resolve to its outcome: `confirmed`, `failed` with a `reason`, or `unconfirmed`.
- `retry()` sends the last status change again, under the same event id.
  After an `unconfirmed` status change the other two reject until a retry is answered, since the change may have been performed.
- `report` and `subscriber` are what Roy holds now, and `observe` reports each change of them.
- `fail` has the failures: `dropSockets`, `dropOnNextEvent`, `offline`, `wrongHubProof`, `forgetPairing`, `expirePairingRequests`, `expireAnswers`, `expireTokens`, `sendFrame` and `restart`.
- `close()` stops the hub.

[Testing in Node](docs/client.md#in-node) shows the client and `startHub` together in one test, without a browser.
This repository's own tests also use `src/hub/testing.ts`, which pairs, starts a session and subscribes on the raw wire, and `src/client/testing.ts`.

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

With `--scenario`, the stand-in performs Roy's side, says what the page should do next, and reports where the page diverged from the scenario.
It then exits with 0 when the page followed the scenario and with 1 when it diverged.
At the stand-in's prompt, `scenarios` lists the scenarios for a page and `scenario <name>` replays one without exiting.

## Example page

`example` holds a minimal subscriber: a tiny fake worklist in plain HTML, CSS and one script, with no framework and no bundler.
It shows the whole integration in one file, and its fake backend can be made to fail, refuse or stall, so that every path can be seen.

```sh
pnpm run hub      # the stand-in hub, in one terminal
pnpm run example  # the page at http://localhost:8000, in another
```

The page is also served at `http://127.0.0.1:8000`, which is another origin with a pairing of its own.
[The example's README](example/README.md) says how to use it, and how to replay a scenario against it.

The same page is published at `https://radoverlay.github.io/roy-fhircast/`, once it has been deployed, for trying a public HTTPS page against a hub on your own machine.

```sh
pnpm run hub --origin https://radoverlay.github.io
```

Then open the published page and click "Connect to Roy".
The browser is expected to ask for permission to reach your local machine, and the pairing request then appears at the hub's prompt.
The deploy is manual, so the published page can be older than the sources.
Every site under that address shares its origin, so allow it on the stand-in only, as [on a public page](example/README.md#on-a-public-page) explains.

## Feedback

We would like to hear from developers who try this, and from anyone who reads the protocol.
Please open an issue on this repository.
Keep patient data, and anything else that is confidential, out of it.

These questions are open, and your view on them is welcome:

- Tabs and windows: how does your application use them, and does [one linked window at a time](docs/client.md#one-linked-window) fit it?
- Reload: is [what a reload does](docs/client.md#reload) right, and what should happen to a report whose tab was closed?
- Pairing: the [pairing design](spec/protocol.md#pairing-and-session) is waiting for an independent security review, and findings before that are welcome.
- Extension URLs: should the two FHIR extensions under a RadOverlay URL, for a [case fact](spec/protocol.md#case-facts) and for the [status event of a close](spec/protocol.md#confirming-a-status-change), be shaped differently or be replaced by something that exists?
- Drafts: how often should Roy send a draft for the subscriber to store, and what does storing one cost you?
- Versions: what do you need from the [version handshake](docs/client.md#versions-and-stability), given how long your releases stay in the field?
- Allowed origins: would a list of exact origins work for you, or does each of your sites have a hostname of its own?
- Shared machines: does any of your sites run the subscriber on a machine that several users are signed in to at once, such as a remote desktop server?

## Development

Requires Node 26 or later and [pnpm](https://pnpm.io/).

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
