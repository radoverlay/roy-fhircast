# Using the client

This guide is for a developer who connects a web application, the subscriber, to Roy.
The client is the browser library in `src/client`.
It pairs with Roy, keeps the connection, tells Roy which report is open, and hands the page each draft to store and each sign to perform.
It is experimental, and its interface may change with any commit.

The [protocol](../spec/protocol.md) describes the wire, and the [example page](../example/README.md) is a complete subscriber in one file.

## The whole integration

```ts
import {
  ACTION_STATUS,
  connect,
  Failure,
  Refusal,
  type Case,
  type Link,
  type LinkState,
  type StatusAction,
} from "./roy-fhircast/src/client/index.ts";

const link = await connect({
  app: { name: "Example Worklist", version: "1.0.0" },
  user: { name: "Kim Example", email: "kim@example.org" },
  interactive: false,
  onState: showStatus,
  onReport: showLinked,
});

// Store each draft. Roy is told that it is stored when this resolves.
link.onReportText(async (text, meta) => {
  await saveDraft(meta.reportId, text);
});

// Perform a sign, preliminary sign, addendum or discard. Resolve only once it is done.
link.onReportStatus(async (action, meta) => {
  const outcome = await changeStatus(meta.eventId, meta.reportId, action, meta.text);
  if (outcome === "locked") throw new Refusal("The report is locked by another user.");
  if (outcome === "unavailable") throw new Failure("The report store is not available.");
});

connectButton.addEventListener("click", () => void link.connect());
linkHereButton.addEventListener("click", () => void link.connect({ takeOver: true }));

// Tell Roy which case is on screen, on every page load and whenever a case opens.
const shown = caseOnScreen();
if (shown) link.openReport(shown).catch(showWarning);
```

That is all of it, with one rule for the backend: [a repeated event id is a duplicate](#the-duplicate-rule).
The rest of this guide explains each part.

## Connecting

`app` is the subscriber, which Roy names in its pairing prompt.
`user` is who is signed in to the subscriber, which Roy shows beside its own user.
Both are required, and `connect` rejects with a `TypeError` when one is missing.
In a browser that is the only time it rejects.

The first connection needs a click, for two reasons.
The browser may ask the user for permission to reach Roy, and Roy asks the user to approve the website, which is the pairing.
With `interactive: false`, the client connects on page load only when neither prompt would appear, and otherwise stops and waits.
`link.connect()` from a click then goes ahead.
A page served from `http://localhost` is never held back for the browser's permission, as [browser access to loopback](browser.md) explains.

`connect` resolves once the first attempt has ended, however it ended, so `await connect(...)` does not mean that the link is connected.
The outcome is in `link.state`, and each later change arrives through `onState`.
Once connected, the client reconnects on its own when the connection is lost.

Register the handlers right after `await connect(...)`, before any other `await`, so that no event finds the page without its handler.

| Option        | Default  | Meaning                                                                              |
| ------------- | -------- | ------------------------------------------------------------------------------------ |
| `app`         | Required | `{ name, version }` of the subscriber.                                               |
| `user`        | Required | `{ name, email }` of who is signed in to the subscriber.                             |
| `onState`     | None     | Called with each new [state](#states), starting with `connecting`.                   |
| `onReport`    | None     | Called when [`link.report`](#the-open-report) becomes another report, or none.       |
| `interactive` | `true`   | Whether this first attempt comes from a click.                                       |
| `takeOver`    | `false`  | Whether this first attempt takes the link from [another window](#one-linked-window). |
| `log`         | None     | Receives event names, ids and statuses, and never the contents of a message.         |

`ConnectOptions` in [`src/client/types.ts`](../src/client/types.ts) lists a few more, which exist for tests and for running the client [in Node](#in-node).

`link.disconnect()` closes the connection, and the state becomes `stopped` with the reason `disconnected`.
Roy keeps the report it has open.
`link.forgetPairing()` also deletes the stored pairing.
`link.connect()` connects again after either.

## States

A state is an object with a `status`.
Show a "Connect to Roy" button, which calls `link.connect()`, in every state that waits for the page.

| `status`            | Meaning                                                                        | Waits for the page |
| ------------------- | ------------------------------------------------------------------------------ | ------------------ |
| `connecting`        | An attempt is under way.                                                       | No                 |
| `pairing`           | Roy shows a prompt that names the website, and the user has yet to approve it. | No                 |
| `connected`         | Carries `user` and `app`, which describe the Roy side, and `protocolVersion`.  | No                 |
| `reconnecting`      | The connection was lost, and the client tries again, waiting longer each time. | No                 |
| `linked-elsewhere`  | Roy is linked in [another window](#one-linked-window).                         | Yes                |
| `pairing-needed`    | Roy accepts no pairing of this browser, and making one needs a click.          | Yes                |
| `permission-needed` | The browser may ask for permission to reach Roy, which needs a click.          | Yes                |
| `permission-denied` | The browser, or a policy, blocks the page from reaching Roy.                   | Yes                |
| `unreachable`       | Roy did not answer. Carries `permission`.                                      | Yes                |
| `stopped`           | Carries `reason`.                                                              | Yes                |

```ts
function showStatus(state: LinkState) {
  const waiting = !["connecting", "pairing", "connected", "reconnecting"].includes(state.status);
  const elsewhere =
    state.status === "linked-elsewhere" ||
    (state.status === "stopped" && state.reason === "replaced");
  connectButton.hidden = !waiting || elsewhere;
  linkHereButton.hidden = !elsewhere;
  statusLine.textContent =
    state.status === "connected" ? `Roy: ${state.user.name}` : `Roy: ${state.status}`;
}
```

Many users of a subscriber will not have Roy, so treat `unreachable` after a page load as normal: show the button, and no error.
With a `permission` of `granted`, Roy is not running or not installed.
With `prompt`, the browser may also have blocked the call.
An origin that is not on Roy's list of [allowed origins](#allowed-origins) looks the same, because the browser hides the hub's refusal from the page.

`pairing-needed` carries a `reason`.
With `not-paired`, this browser holds no pairing.
With `not-recognized`, it holds one that the hub says it does not know: either Roy has forgotten the pairing, or something other than Roy answered.
Say so to the user, and let them connect again from a click.
That click pairs with whatever is listening on Roy's port, so they should go on only if Roy itself then shows its prompt, as [what the proofs show](../spec/protocol.md#what-the-proofs-show) explains.

| `reason` of `stopped` | Meaning                                                                  |
| --------------------- | ------------------------------------------------------------------------ |
| `disconnected`        | The page called `link.disconnect()`.                                     |
| `replaced`            | Another window took the link over.                                       |
| `pairing-denied`      | The user declined the pairing in Roy.                                    |
| `pairing-timed-out`   | Nobody answered Roy's pairing prompt in time.                            |
| `wrong-hub-proof`     | Something other than Roy is listening at the hub address.                |
| `no-shared-version`   | Roy and the client share no protocol version, so one of them is too old. |
| `hub-error`           | The hub gave an answer that the client has no rule for.                  |

## Opening and closing a report

`openReport` takes the case as named facts, and the client writes each to its place in the FHIR resources, as [case facts](../spec/protocol.md#case-facts) lists.

```ts
const facts: Case = {
  report: { id: "report-1", status: "partial", text: "Existing draft text." },
  patient: { id: "TEST-0001", name: "Test Patient", birthDate: "1970-01-01", sex: "other" },
  studies: [
    { accession: "ACC-0001", modalities: ["CT"], description: "CT chest", reasonForExam: "Cough" },
    { accession: "ACC-0002", modalities: ["CT"], description: "CT abdomen" },
  ],
  facts: [{ label: "Referring physician", value: "Dr. Example" }],
};
```

Three facts are required: `report.id`, `patient.id`, and at least one study with its `accession`.
Everything else may be left out, so a site decides how much of the patient it shows Roy.

| Fact                  | Meaning                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| `report.id`           | The subscriber's own id for the report: 1 to 64 letters, digits, hyphens and dots.              |
| `report.status`       | The FHIR status that the subscriber has stored. Leave it out when nothing is written yet.       |
| `report.text`         | The report text that the subscriber has stored, if any, as plain text.                          |
| `patient.id`          | The medical record number.                                                                      |
| `patient`, the rest   | `name`, `birthDate` as `YYYY-MM-DD`, and `sex` as `male`, `female`, `other` or `unknown`.       |
| `studies[].accession` | The accession number. A report that covers several accessions lists each as a study.            |
| `studies[].started`   | When the study began, as a date and time with its zone, such as `2026-01-15T09:30:00+01:00`.    |
| `studies[]`, the rest | `studyInstanceUid`, `modalities`, `description`, `procedure`, `reasonForExam`, `orderComments`. |
| `facts`               | Any other fact, as a `label` and a `value` that Roy shows to the radiologist.                   |

`ACTION_STATUS` maps each action to the status it leaves, such as `sign` to `final`.
A backend can store `ACTION_STATUS[action]` and pass it back as `report.status` at the next open.

`openReport` rejects a report id, a birth date or a study start of the wrong form, before anything is sent.
A time without a zone is the usual mistake.

`openReport` replaces whatever report was open before, so there is no need to close in between.
It may be called while the link is not connected: the client remembers the case and publishes it once connected.
Its promise resolves when the hub has accepted the open, and stays pending while the link is not connected, so do not `await` it on the way to showing the case.
It rejects when the facts are not valid, and with a `HubError` when the hub refuses the open.

Call `link.closeReport()` when the case leaves the screen without a status change.
After a status change the client closes the report itself.
A `closeReport` called while a status handler is running waits for the handler, so that Roy still learns whether the sign succeeded.

### The open report

`link.report` is the report that this link has open at the hub, as `{ id, status }`, or `undefined`.
`onReport` is called whenever it changes: after the page's own open and close, after a status change, when another window takes the link, and when a reload finds the report that this tab had open.

The report that `onReport` gives is not always the case on screen.
After a [reload](#reload) or a navigation, the client takes back the report that the tab had open before, and Roy's drafts and signs for it then reach this page's handlers.
So compare `report.id` with the case on screen, and close the report when they differ.
In the handlers, always store under `meta.reportId`, and never under whatever is on screen.

```ts
function showLinked(report: Link["report"]) {
  const linked = report !== undefined && report.id === caseOnScreen()?.report.id;
  linkedBadge.hidden = !linked;
  if (report && !linked) void link.closeReport();
}
```

## Drafts and status changes

Roy sends the report text as a draft, as often as it chooses.
Each draft is the full text, as plain text with lines separated by `\n`, and replaces the one before.
Without a text handler the client tells Roy that the draft was received only.

Roy offers four actions that change the status of the report: `sign`, `preliminary`, `addendum` and `discard`.
The subscriber performs the action under its own session.
`meta.text` is the full report text to store with the new status, and is left out only on a `discard`.
For an `addendum` it is the whole amended report, not the added part alone.
Without a status handler the client answers with an error.

Resolve the status handler only once the report is stored and queued for delivery.
The client then tells Roy that the action is done and closes the report, `onReport` is called with `undefined`, and the case should leave the screen.
From that moment the client refuses every later update for that report without calling a handler, so no late draft can land on a signed report.

`meta` holds `eventId` and `reportId`, and two content versions that a subscriber has no need to store.
Updates are handled one at a time, in the order Roy sent them, so a handler that never settles holds up every update behind it.

Roy waits 10 seconds for an answer, while the handler runs on.
After that Roy shows a status change as not confirmed, and sends nothing else for that report but the same action again.
When the handler resolves later, the client still answers and closes the report, and Roy takes that as the confirmation.
The same holds when the connection drops while the handler runs: the close confirms the change once it reaches Roy.

### Errors from a handler

Throw to tell Roy that a draft or an action failed.

| Thrown        | What Roy is told                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------ |
| `Refusal`     | Refused, with the error's message: the subscriber declined, as for a locked report.              |
| `Failure`     | Failed, with the error's message: the subscriber tried and could not.                            |
| Anything else | Failed, with the fixed text "The subscriber failed.". The error's own message stays in the page. |

Roy shows the message of a `Refusal` or a `Failure` to the radiologist, so write it for that reader and keep patient data out of it.
An unexpected error, such as one from the backend, may hold patient data, which is why only these two classes carry their message across.
Either way Roy shows the reason, keeps the case open, and lets the user try again.

### The duplicate rule

Roy may send the same action again, with the same `meta.eventId`, when it saw no answer or the user retries after a failure.
**The subscriber's backend must treat a second request under the same event id as a duplicate, and answer it as it answered the first.**
A retried sign must never create two final reports.

The client helps only for as long as the page lives.
It does not run the handler again for an event id whose handler resolved, and it never runs two handlers at once.
It does run the handler again for an event id whose handler threw, because that is how a user retries a failed sign.
A page that was reloaded has no such memory, and neither has a window that took the link over.
So the check belongs in the backend.

```ts
// On the subscriber's server. `db` stands for its own storage.
async function changeStatusOnce(
  eventId: string,
  reportId: string,
  action: StatusAction,
  text?: string,
) {
  return db.transaction(async (tx) => {
    // A unique key on the event id makes a second request wait for the first, then find its row.
    const earlier = await tx.findStatusChange(eventId);
    if (earlier) return earlier.outcome;
    const outcome = await tx.storeReport(reportId, ACTION_STATUS[action], text);
    // A change that did not happen leaves no row, so that a retry can perform it.
    if (outcome === "done") await tx.insertStatusChange({ eventId, reportId, action, outcome });
    return outcome;
  });
}
```

- Record the event id in the same transaction as the status change, so that neither exists without the other.
- Keep the record for as long as the report, since a retry is started by a person and has no time limit.
- A new sign after a newer draft is a new event with a new id, and is performed.

## One linked window

Roy is linked to one window at a time: one tab or window, of one website, on the whole machine.
All tabs of one origin share the pairing, so the user approves the website once, yet only one of them holds the link.

A second window that connects is refused, and its state becomes `linked-elsewhere`.
Show that in plain words, such as "Roy is linked in another window", with a "Link this window" button.
`link.connect({ takeOver: true })` takes the link at once, and `link.connect()` succeeds once the other window has closed.

The window that lost the link stops with the reason `replaced`, and `link.report` becomes `undefined`.
It never connects again on its own, since two windows that did would take the link from each other without end.
Show it as no longer linked, with the same button.

Roy keeps its open report through a takeover, but the window that took over does not have it.
That window calls `openReport` for its own case, as on any page load.
Until it does, no subscriber has the report open, and a sign that Roy sends fails at once.

Pass `takeOver` only where a person chose this window.

- From a click on "Link this window".
- On load, in an application that opens each case in a window of its own, with `connect({ interactive: false, takeOver: true })`.
- Never from `onState`, in answer to `replaced` or `linked-elsewhere`.

In an application with a worklist window beside a viewer window, only the window that holds the report should call `connect`.

Whether one linked window at a time fits is the part we are least sure of, and [the README](../README.md#feedback) asks for views on it.

## Reload

A page that reloads loses its connection, while Roy keeps the report that the page had opened.
The page cannot tell Roy in time that it is going away, so do not try to close the report as the page unloads.

On every page load, call `openReport` for the case on screen, with the status and the text that the backend has stored.
That brings Roy in step with the subscriber, and for the same report Roy keeps what it has written since.

A page that does not do so still gets its report back.
The client keeps the id of its open event in the tab's `sessionStorage`, and takes the report back when the hub sends that event again.
`onReport` is then called, and drafts and status changes reach the handlers as before.
The storage belongs to the tab, so after a navigation the next page in the tab gets the report of the page before it, which is why `onReport` must compare.

A reload is not a takeover, and needs no `takeOver`.
Roy frees the link when it sees the old page's socket close, which takes milliseconds.
A page that is back sooner is refused once, so the client waits half a second and asks again before it reports `linked-elsewhere`.

Three more things to know:

- A sign that the page was performing when it reloaded can reach the handler again, under the same `meta.eventId`.
  Only the backend's [check for a repeated event id](#the-duplicate-rule) keeps it from signing twice.
- When a tab closes with a report open, Roy keeps the report until a subscriber opens another one or closes it.
  Until then a sign that Roy sends fails at once, since no subscriber has the report open.
- "Duplicate tab" copies `sessionStorage`.
  A copy that connects with `takeOver` as it loads takes the original's report back, as a reloaded page would.
  A page that calls `openReport` for its own case on load is not affected.

Use one link per tab.

## Testing without Roy Desktop

Roy Desktop's hub is not released yet, so the [stand-in hub](../README.md#stand-in-hub) is the only hub to test against.
It plays Roy's side, and its prompt stands in for the report editor.

### By hand

Start the stand-in with `pnpm run hub`, connect a page served from `http://localhost`, and drive Roy from the prompt.
The stand-in must run on the machine where the browser runs, since the page reaches it at `127.0.0.1`.
With a remote development machine, a container or WSL, forward port 44769 to it.

### Against a scenario

`pnpm run hub --scenario 04-draft-saved` plays Roy's side of that [scenario](../scenarios/README.md#replaying-a-scenario-against-a-page), says what the page should do at each step, and reports where the page diverged.
It exits with 0 when the page followed the scenario and with 1 when it diverged, so a browser test in CI can rely on the exit code.

### In Node

The client runs in Node, which is enough to test a subscriber's own handlers and backend calls without a browser.
`startHub` from `src/hub/hub.ts` starts the stand-in in the same process, and `nodePage` from `src/client/node.ts` gives the options that stand in for a browser page.
Both need Node 26, and `startHub` needs the `ws` package.

```ts
import { connect } from "./roy-fhircast/src/client/index.ts";
import { nodePage } from "./roy-fhircast/src/client/node.ts";
import { startHub } from "./roy-fhircast/src/hub/hub.ts";

const hub = await startHub({ port: 0 });
const link = await connect({
  app: { name: "Example Worklist", version: "1.0.0" },
  user: { name: "Kim Example", email: "kim@example.org" },
  hub: hub.origin,
  ...nodePage("http://localhost:5173"),
});
link.onReportText(async (text, meta) => saveDraft(meta.reportId, text));
await link.openReport({
  report: { id: "report-1" },
  patient: { id: "TEST-0001" },
  studies: [{ accession: "ACC-0001" }],
});

const outcome = await hub.sendText("Synthetic text.");
console.assert(outcome.result === "confirmed");

link.disconnect();
await hub.close();
```

`startHub` approves every pairing unless told otherwise, so the `connect` above pairs by itself.
The hub it gives has Roy's controls, such as `hub.setStatus("sign")` and `hub.retry()`, and failures to inject under `hub.fail`.
`nodePage(origin)` keeps the pairing and the tab's storage in memory, so passing the same object to a second `connect` acts as the same tab after a reload.

In Node nothing hides the hub's answers.
An origin that the hub does not allow ends in `stopped` with `hub-error`, where a browser would show `unreachable`.

## Getting the client

There is no package and no release yet.
Until there is one, copy three directories at a commit that you record: `src/client`, `src/fhir` and `src/protocol`.
They import each other by relative paths, so they must stay beside each other.
`src/client/index.ts` is the one entry file.

The client has no dependencies, and uses only what a browser provides: `fetch`, `WebSocket`, Web Crypto, IndexedDB and `sessionStorage`.
The page must be a secure context, which a public HTTPS page and a local `http://localhost` page both are.

In a TypeScript project, import the entry file as it is.
The sources import each other with the `.ts` ending, which TypeScript accepts with `allowImportingTsExtensions`, and their syntax is erasable, so any tool that strips types can take them.

For a plain JavaScript page, one command in a checkout of this repository writes the client as JavaScript modules, each with a type declaration beside it.

```sh
pnpm install
pnpm exec tsc --noEmit false --declaration --rewriteRelativeImportExtensions --outDir dist
```

Copy `dist/src/client`, `dist/src/fhir` and `dist/src/protocol`, again beside each other, and import `client/index.js` from a `<script type="module">`.
The test files, `testing` and `node` are not part of what a page loads.

## Allowed origins

Roy's hub answers only the origins on its list, which RadOverlay manages.
To have an origin added, ask RadOverlay, and name each origin exactly, with its scheme, hostname and port, including the ones for staging.
Whether the list will take patterns, for a product that has one hostname per site, is not decided.

The stand-in hub allows every `http://localhost` and `http://127.0.0.1` origin, on any port, and each origin named with `--origin`.

## Versions and stability

Nothing here is stable.
There are no releases and no version numbers to depend on, and the client's interface and the protocol may both change with any commit.

The protocol has a version handshake, for later.
The client sends the versions it speaks when it pairs, the hub chooses one, and each session answer names it.
Version 0 is the only one, and when Roy and a client share no version, the link stops with `no-shared-version`.
For how long Roy will speak an older version is not decided, and we would like to hear what you need.
