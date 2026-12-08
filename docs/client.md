# Using the client

This page is a guide for a developer who connects a web application, the subscriber, to Roy.
The [protocol](../spec/protocol.md) describes the wire, and [browser access to loopback](browser.md) has the browser rules that the client follows.
The client is experimental, and its interface may change with any commit.

- [Getting the client](#getting-the-client)
- [Connecting](#connecting)
- [States](#states)
- [Opening and closing a report](#opening-and-closing-a-report)
- [Storing drafts](#storing-drafts)
- [Performing a status change](#performing-a-status-change)
- [Reload](#reload)
- [One linked window](#one-linked-window)
- [The log](#the-log)
- [Allowed origins](#allowed-origins)
- [Testing without Roy Desktop](#testing-without-roy-desktop)
- [Versions and stability](#versions-and-stability)

## Getting the client

There is no package and no release yet.
Until there is one, take a copy of three directories at a commit that you record: `src/client`, `src/fhir` and `src/protocol`.
The client imports from all three, by relative paths, so they must stay beside each other.
A Git submodule or a copied folder both work.
Move to a newer commit on purpose, and read what changed, since nothing here is stable yet.

`src/client/index.ts` is the one entry file.
The client has no dependencies, and uses only what a browser provides: `fetch`, `WebSocket`, Web Crypto, IndexedDB and `sessionStorage`.
The page must be a secure context, which a public HTTPS page and a local `http://localhost` page both are.

### In a TypeScript project

Import the entry file as it is.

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
```

The sources import each other with the `.ts` ending, which TypeScript accepts with `allowImportingTsExtensions`.
Their syntax is erasable, which means that removing the types leaves valid JavaScript, so a bundler, or any tool that strips types, can take them as they are.
The test files, `testing.ts` and `node.ts` are not part of what a page loads.

### In a plain JavaScript page

One command in a checkout of this repository writes the client as JavaScript modules, each with a type declaration beside it.

```sh
pnpm install
pnpm exec tsc --noEmit false --declaration --rewriteRelativeImportExtensions --outDir dist
```

Copy `dist/src/client`, `dist/src/fhir` and `dist/src/protocol`, again beside each other, and import `client/index.js` from a `<script type="module">`.
The files named `*.test.js`, `testing.js` and `node.js`, and their declarations, can be left behind.
No bundler is needed.
The `.d.ts` files give a JavaScript project with `checkJs` the same types.

Node can also strip the types by itself, with `stripTypeScriptTypes` from `node:module`.
The [example's server](../example/server.ts) does that for each file as it serves it, which suits development and nothing else.

### What the entry file exports

| Export                                | Use                                                                         |
| ------------------------------------- | --------------------------------------------------------------------------- |
| `connect`                             | Connects the page to Roy, and gives the link.                               |
| `Refusal`, `Failure`                  | Errors for a handler to throw, with a message that Roy shows.               |
| `HubError`                            | The error of a request that the hub refused. It carries `status`.           |
| `ACTION_STATUS`                       | The report status that each action leaves, such as `sign` and `final`.      |
| `memoryKeyStore`, `indexedDbKeyStore` | The two key stores, for the `keyStore` option.                              |
| Types                                 | `Case`, `Link`, `LinkState`, `ConnectOptions`, `StatusAction` and the rest. |

## Connecting

```ts
const link = await connect({
  app: { name: "Example Worklist", version: "1.0.0" },
  user: { name: "Kim Example", email: "kim@example.org" },
  interactive: false,
  onState: showStatus,
  onReport: showLinked,
});

connectButton.addEventListener("click", () => void link.connect());
linkHereButton.addEventListener("click", () => void link.connect({ takeOver: true }));
```

`app` is the subscriber, which Roy names in its pairing prompt.
`user` is who is signed in to the subscriber, which Roy shows beside its own user.
Both are required, with both of their fields, and `connect` rejects with a `TypeError` when one is missing.
In a browser that is the only time it rejects.

The first connection needs a click, for two reasons.
The browser may ask the user for permission to reach Roy, and Roy asks the user to approve the website, which is the pairing.
`interactive` says whether the call comes from a click, and it defaults to `true`.
With `interactive: false` the client connects on page load only when neither prompt would appear, and otherwise stops and waits.
A page served from `http://localhost` or `http://127.0.0.1` is never held back for the browser's permission, as [browser access to loopback](browser.md) explains.
`link.connect()` from a click then goes ahead.
It takes the same `interactive` option, again `true` by default.

Roy is linked to one window at a time.
`takeOver` says whether an attempt takes the link from another window that holds it, and it defaults to `false`.
It is separate from `interactive`, and [one linked window](#one-linked-window) says when to pass it.

`connect` resolves once the first attempt has ended, however it ended, so `await connect(...)` does not mean that the link is connected.
The outcome is in `link.state`, and each later change arrives through `onState`.
Once connected, the client reconnects on its own when the connection is lost.

Register the handlers right after `await connect(...)`, before any other `await`.
No event can arrive in between, so no draft or sign finds the page without its handler.

`link.disconnect()` closes the connection, and the state becomes `stopped` with the reason `disconnected`.
Roy keeps the report it has open.
`link.forgetPairing()` also deletes the stored pairing, and the state becomes `pairing-needed`.
`link.connect()` connects again after either.

### Options

| Option        | Default                  | Meaning                                                                                                                                                                                                   |
| ------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`         | Required                 | `{ name, version }` of the subscriber.                                                                                                                                                                    |
| `user`        | Required                 | `{ name, email }` of who is signed in to the subscriber.                                                                                                                                                  |
| `onState`     | None                     | Called with each new [state](#states), starting with `connecting`.                                                                                                                                        |
| `interactive` | `true`                   | Whether this first attempt comes from a click.                                                                                                                                                            |
| `takeOver`    | `false`                  | Whether this first attempt takes the link from [another window](#one-linked-window) that holds it.                                                                                                        |
| `onReport`    | None                     | Called when [`link.report`](#the-open-report) becomes another report, or none.                                                                                                                            |
| `log`         | None                     | Receives what the client does, as [the log](#the-log) describes.                                                                                                                                          |
| `hub`         | `http://127.0.0.1:44769` | The hub's address. Set it when the stand-in runs on another port.                                                                                                                                         |
| `origin`      | `location.origin`        | The page's origin, as the browser sends it. The session proofs cover it.                                                                                                                                  |
| `keyStore`    | `indexedDbKeyStore()`    | Where the pairing is kept. `memoryKeyStore()` keeps it for as long as the page lives.                                                                                                                     |
| `storage`     | `sessionStorage`         | Where the tab keeps the id of its open event, to find its report after a [reload](#reload).                                                                                                               |
| `fetch`       | The global `fetch`       | Replaces `fetch`, for tests.                                                                                                                                                                              |
| `WebSocket`   | The global `WebSocket`   | Replaces `WebSocket`, for tests.                                                                                                                                                                          |
| `permission`  | The browser's answer     | Replaces the query for the browser's permission to reach loopback. It resolves to `granted`, `denied`, `prompt`.                                                                                          |
| `reconnect`   | 500 ms, 30 s and 500 ms  | `{ initialMs, maxMs, takenMs }`: the wait before the second attempt to reconnect, which doubles up to the longest wait, and the pause before the client asks once more when [the link is taken](#reload). |

Only the first seven are meant for a page.
The rest exist for tests and for running the client [in Node](#in-node).

### Who is signed in

Each side tells the other who is signed in, and each can show it.
The `connected` state carries Roy's user.
The client does not compare the two, and a difference blocks nothing in this version.
A page that wants to warn its user about a difference compares them itself.

## States

A state is an object with a `status`.
Show a "Connect to Roy" button, which calls `link.connect()`, in every state that waits for the page.
Where another window holds the link, show a "Link this window" button instead, as [one linked window](#one-linked-window) describes.

| `status`            | Meaning                                                                        | Waits for the page |
| ------------------- | ------------------------------------------------------------------------------ | ------------------ |
| `connecting`        | An attempt is under way.                                                       | No                 |
| `pairing`           | Roy shows a prompt that names the website, and the user has yet to approve it. | No                 |
| `connected`         | Carries `user`, `app` and `protocolVersion`.                                   | No                 |
| `reconnecting`      | The connection was lost, and the client tries again, waiting longer each time. | No                 |
| `linked-elsewhere`  | Roy is linked in another window, which may belong to another website.          | Yes                |
| `pairing-needed`    | Roy accepts no pairing of this browser, and making one needs a click.          | Yes                |
| `permission-needed` | The browser may ask for permission to reach Roy, which needs a click.          | Yes                |
| `permission-denied` | The browser, or a policy, blocks the page from reaching Roy.                   | Yes                |
| `unreachable`       | Roy did not answer. Carries `permission`.                                      | Yes                |
| `stopped`           | Carries `reason`.                                                              | Yes                |

In `connected`, `user` is who is signed in to Roy and `app` describes Roy, each with the same fields as the options of the same name.
`protocolVersion` is the number of the protocol version in use, which is `0` today, so do not test it for truth.

`pairing-needed` carries a `reason`.

| `reason`         | Meaning                                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `not-paired`     | This browser holds no pairing.                                                                                 |
| `not-recognized` | This browser holds a pairing that the hub says it does not know. The client keeps it until a new one succeeds. |

With `not-recognized`, either Roy has forgotten the pairing or something other than Roy answered.
Tell the user so, in words that say what changed, and let them connect again from a click.
That click makes a new pairing with whatever is listening on Roy's port, and nothing in the exchange shows that it is Roy.
They should go on only if Roy then shows its prompt, as [what the proofs show](../spec/protocol.md#what-the-proofs-show) explains.

In `unreachable`, a `permission` of `granted` means that Roy is not running, or is not installed, which the page cannot tell apart.
With `prompt` the browser may also have blocked the call, and cannot say which.
An origin that is not on Roy's list of [allowed origins](#allowed-origins) looks the same in a browser, because the browser hides the hub's refusal from the page.
Many users of a subscriber will not have Roy, so treat `unreachable` after a page load as normal: show the button, and no error.

| `reason` of `stopped` | Meaning                                                                  |
| --------------------- | ------------------------------------------------------------------------ |
| `disconnected`        | The page called `link.disconnect()`.                                     |
| `replaced`            | Another window took the link over.                                       |
| `pairing-denied`      | The user declined the pairing in Roy.                                    |
| `pairing-timed-out`   | Nobody answered Roy's pairing prompt in time.                            |
| `wrong-hub-proof`     | Something other than Roy is listening at the hub address.                |
| `no-shared-version`   | Roy and the client share no protocol version, so one of them is too old. |
| `hub-error`           | The hub gave an answer that the client has no rule for.                  |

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

## Opening and closing a report

Tell Roy which case is on screen with named facts.
The client writes each fact to its place in the FHIR resources, as [case facts](../spec/protocol.md#case-facts) lists.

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

link.openReport(facts).catch(showWarning);
```

Three facts are required: `report.id`, `patient.id`, and at least one study with its `accession`.
Everything else may be left out, so a site decides how much of the patient it shows Roy.

| Fact                  | Meaning                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------- |
| `report.id`           | The subscriber's own id for the report: 1 to 64 letters, digits, hyphens and dots.                      |
| `report.status`       | The status the subscriber has stored. Leave it out when nothing is written yet.                         |
| `report.text`         | The report text the subscriber has stored, if any, as plain text.                                       |
| `patient.id`          | The medical record number.                                                                              |
| `patient`, the rest   | `name`, `birthDate` as `YYYY-MM-DD`, and `sex` as `male`, `female`, `other` or `unknown`.               |
| `studies[].accession` | The accession number. A report that covers several accessions lists each as a study.                    |
| `studies[]`, the rest | `studyInstanceUid`, `modalities`, `description`, `procedure`, `reasonForExam`, `orderComments`, `date`. |
| `facts`               | Any other fact, as a `label` and a `value` that Roy shows to the radiologist.                           |

`report.status` is a FHIR report status.
The ones this link uses are `registered`, which is the default, and the four that an action leaves: `partial` after a draft, `preliminary`, `final`, `amended` after an addendum, and `cancelled` after a discard.
`ACTION_STATUS` maps each action to its status, so a backend can store `ACTION_STATUS[action]` and pass it back at the next open.

`openReport` replaces whatever report was open before, so there is no need to close in between.
It may be called while the link is not connected: the client remembers the case and publishes it once connected.

The promise resolves when the hub has accepted the open, or when a later `openReport` or `closeReport` replaced this call first.
While the link is not connected it stays pending, which can be for as long as Roy is not running.
So do not `await` it on the way to showing the case, as the sample above does not.
It rejects when the facts are not valid, and with a `HubError` when the hub refuses the open.
It never throws.

```ts
void link.closeReport();
```

Call `closeReport` when the case leaves the screen without a status change.
After a sign, or another status change, the client closes the report itself.
The promise resolves once the hub holds no report of this link.
When an open is still on its way, the close follows it, and the promise waits for both.
A later `openReport` ends the wait.

`closeReport` called while a [status handler](#performing-a-status-change) is running is held until the handler settles.
When the handler resolved, the client publishes the close that completes the status change, so Roy shows the report as signed even though the case left the screen meanwhile.
When it threw, the client publishes a plain close.
A status handler that never settles therefore holds the close, and Roy keeps the report open, for as long as the page lives.

### The open report

`link.report` is the report that this link has open at the hub, or `undefined`.

| Field       | Meaning                                                                                                         |
| ----------- | --------------------------------------------------------------------------------------------------------------- |
| `id`        | The `report.id` of the open.                                                                                    |
| `status`    | The status the subscriber has stored, as far as the client knows: from the open, then from each update handled. |
| `versionId` | The hub's content version. It is missing for a moment after the open, and a page has no need for it.            |

`onReport` is called whenever `link.report` becomes another report, or none.
That happens after the page's own open and close, after a status change, when [another window](#one-linked-window) takes the link, and when a [reload](#reload) finds the report that this tab had open.
Use it to show whether the case on screen is linked to Roy.

The report that `onReport` gives is not always the case on screen.
After a [reload](#reload) or a navigation the client takes back the report that the tab had open before, which the page now showing may know nothing of.
Roy's drafts and signs for it then reach this page's handlers.
So compare `report.id` with the case on screen, and when they differ either show that case or close the report, as the sample does.
In the handlers, always store under `meta.reportId`, and never under whatever is on screen.

```ts
function showLinked(report: Link["report"]) {
  const linked = report !== undefined && report.id === caseOnScreen()?.report.id;
  linkedBadge.hidden = !linked;
  // After a reload or a navigation the client can find a report that this page does not show.
  // Roy is then told that it closed.
  if (report && !linked) void link.closeReport();
}
```

## Storing drafts

Roy sends the report text as a draft, as often as it chooses.
Each draft is the full text, as plain text with lines separated by `\n`, and it replaces the one before.

```ts
link.onReportText(async (text, meta) => {
  await saveDraft(meta.reportId, text);
});
```

When the handler resolves, the client tells Roy that the draft is stored.
When it throws, the client tells Roy that storing failed, as [errors from a handler](#errors-from-a-handler) describes.
Without a handler the client answers that the draft was received only.

`meta` holds `eventId`, `reportId`, `versionId` and `priorVersionId`.
Store the text under `reportId`.
The two versions are the hub's content versions, which the client checks, and a subscriber has no need to store them.

Updates are handled one at a time, in the order Roy sent them, drafts and status changes alike.
A handler that never settles holds up every update behind it for as long as the page lives.
Roy waits 10 seconds for an answer.
After that it takes the draft as not confirmed, while the handler runs on, and a late success of a draft changes nothing for Roy.

`onReportText` and `onReportStatus` each set one handler, which replaces an earlier one.
Each returns a function that removes the handler again, for a component that goes away.

## Performing a status change

Roy offers four actions that change the status of the report: `sign`, `preliminary`, `addendum` and `discard`.
The subscriber performs the action under its own session.

```ts
link.onReportStatus(async (action, meta) => {
  const outcome = await changeStatus(meta.eventId, meta.reportId, action, meta.text);
  if (outcome === "locked") throw new Refusal("The report is locked by another user.");
  if (outcome === "unavailable") throw new Failure("The report store is not available.");
});
```

`meta` has the same fields as for a draft, and `text`.
`meta.text` is the full report text to store with the new status, and it is left out only on a `discard`.
For an `addendum` it is the whole amended report as Roy holds it, not the added part alone.

Resolve only once the report is stored and queued for delivery.
The client then tells Roy that the action is done, and closes the report with the new status.
`onReport` is called with `undefined`, and the case should leave the screen.
From the moment the handler resolves, the client refuses every later update for that report without calling a handler, so no late draft can land on a signed report.
Roy sends none either once it has the answer, which also covers a page that reloads before its close has left.

Without a handler the client answers a status change with an error, and Roy shows that the subscriber does not handle status changes.

Roy waits 10 seconds for the answer, then shows the action as not confirmed and offers a retry.
The handler runs on.
When it resolves later, the client still answers and closes the report, and Roy takes that as the confirmation.
Until Roy has an answer it sends nothing else for that report, neither a draft nor a second sign, since the first may still succeed.
It can only send the same action again, as [the duplicate rule](#the-duplicate-rule) describes.
When the handler throws later, Roy is free again.

When the connection drops while the handler runs, the answer has no way to Roy.
The close then says it in its place.
The client publishes it once it is connected again, or at once when it has not noticed the drop yet, and Roy takes it as the confirmation.

### Errors from a handler

Throw to tell Roy that a draft or an action failed.

| Thrown        | What Roy is told                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------ |
| `Refusal`     | Refused, with the error's message: the subscriber declined, as for a locked report.              |
| `Failure`     | Failed, with the error's message: the subscriber tried and could not.                            |
| Anything else | Failed, with the fixed text "The subscriber failed.". The error's own message stays in the page. |

Roy shows the message of a `Refusal` or a `Failure` to the radiologist.
Write it for that reader, in the language they read, and keep patient data out of it.
An error that the page did not expect, such as one from its backend, may hold patient data, which is why only these two classes carry their message across.

In this version Roy treats a refusal and a failure alike: it shows the reason, keeps the case open, and lets the user try again.

### The duplicate rule

Roy may send the same action again, with the same `meta.eventId`, when it saw no answer or the user retries after a failure.
The subscriber's backend must treat a second request under the same event id as a duplicate, and answer it as it answered the first.
A retried sign must never create two final reports.

The client helps for as long as the page lives.
It does not run the handler again for an event id whose handler resolved, and it never runs two handlers at once.
It does run the handler again for an event id whose handler threw, because that is how a user retries a failed sign.
A page that was reloaded has no such memory, and neither has a window that took the link over while a sign was unanswered.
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

- The key is the event id alone, which Roy makes and which is unique.
- Record the event id in the same transaction as the status change, so that neither exists without the other.
- Keep the record for as long as the report, since a retry is started by a person and has no time limit.
- A request that arrives while the first is still running waits for it, and then answers the same.
- A new sign after a newer draft is a new event with a new id, and is performed.

## Reload

A page that reloads loses its connection, while Roy keeps the report that the page had opened.
The page cannot tell Roy in time that it is going away, so do not try to close the report as the page unloads.

On every page load, call `openReport` for the case on screen, with the status and the text that the backend has stored.

```ts
const shown = caseOnScreen();
if (shown) {
  const stored = await loadStored(shown.report.id);
  link.openReport({ ...shown, report: { ...shown.report, ...stored } }).catch(showWarning);
}
```

That open replaces what Roy held with what the subscriber has stored, and for the same report the hub keeps the content that Roy has shared since.
A page that restores its case from the address does this without extra work.
A draft or a sign that Roy sends before that open has reached it is still handled, because the client first takes back the report that the tab had open, as described next.

A page that does not call `openReport` on load still gets its report back.
The client keeps the id of its open event in the tab's `sessionStorage`, and takes the report back when the hub sends that event again after the reload.
`link.report` is then set, `onReport` is called, and drafts and status changes reach the handlers as before.
The report then carries the status and the text of the first open, which may be older than what the backend has stored, so the call on load is the better choice.
When that report is not the case on screen, call `closeReport()` from `onReport`, as the sample under [the open report](#the-open-report) does.

A reload is not a takeover, and needs no `takeOver`.
Roy frees the link when it sees the socket of the page before the reload close, which takes milliseconds on one machine.
A page that is back sooner is refused, as a second window would be, so the client pauses and asks once more before it reports `linked-elsewhere`.
A reconnect after a lost connection works the same way.
The pause is 500 ms, and `reconnect.takenMs` changes it.

One reload can still end in `linked-elsewhere` with no other window open: a second reload that comes just as the page connects.
Roy then holds the link for the page that is gone, for up to 5 seconds, and `link.connect()` gets through after that.

The client takes back only the open event that this tab published, and it reads that id once, when `connect` is called.
Use one link per tab: a second one, as in a frame of the same origin, is refused like any second window, and the two would keep their ids in the same place.

"This tab" means the tab, whatever page it now shows, since `sessionStorage` belongs to the tab and the origin and not to one page.
Several things follow.

- After a navigation within the tab, as from the page of one case to the page of another, the new page takes back the report of the page before it.
  A page that calls `openReport` for its own case as soon as it has connected replaces that report without ever having it.
  A page that first waits for something, as the sample above waits for `loadStored`, has the earlier report in between, and `onReport` says so.
- A page in a sandboxed frame has no `sessionStorage`, and finds nothing after a reload.

There is one known limit.
"Duplicate tab" copies `sessionStorage`, and so does `window.open` unless the window is opened with `noopener`.
The copy so holds the id of the original's open event.
It is refused like any second window, and the original keeps the link and its report.
A link that was refused forgets the id, so a click on "Link this window" in the copy takes the link and no report, as in any other window.
A copy that takes over as it loads, with `takeOver` passed to `connect`, was never refused.
It takes the original's report back, as a reloaded page would, and learns of it through `onReport`.
A page that calls `openReport` for its own case on load is not affected, since that case replaces the report.

When a tab closes with a report open, Roy keeps the report until a subscriber opens another one or closes it.
Until then no subscriber has the report open, and a sign that Roy sends fails at once, with that as the reason.

The duplicate memory of the client does not survive a reload, as [the duplicate rule](#the-duplicate-rule) says.
The open on load does not stop Roy from retrying a status change that it saw no answer to.
So a sign that the page was performing when it reloaded can reach the handler again after the reload, under the same `meta.eventId`, even though the backend has performed it.
The backend's check for a repeated event id is the only thing that keeps that from signing twice.

## One linked window

Roy is linked to one window at a time: one tab or window, of one website, on the whole machine.
All tabs of one origin in one browser share the pairing, so the user approves the website once, yet only one of them holds the link.

A second window that connects is refused, and its state becomes `linked-elsewhere`.
The window that holds the link notices nothing.
The client asks twice, half a second apart, since a page that has just gone may still hold the link, and then does not ask again on its own.
`link.connect()` asks again, and succeeds once the other window has closed or disconnected.
`link.connect({ takeOver: true })` takes the link at once.

Show `linked-elsewhere` in plain words, such as "Roy is linked in another window", with a "Link this window" button that takes over.
The [states](#states) sample does that.

The window that lost the link stops with the reason `replaced`.
Its link lets go of its report: `link.report` becomes `undefined` and `onReport` is called.
It never connects again on its own, since two windows that did would take the link from each other without end.
Show it as no longer linked, with the same "Link this window" button.

Roy keeps its open report through a takeover, and the window that took over does not have it.
That window calls `openReport` for its own case, as on any page load, which replaces the report or opens the same one again.
Until it does, no subscriber has the report open, and a sign that Roy sends fails at once, with that as the reason.
A status change that the replaced window left unanswered can reach the new window as a retry under the same `meta.eventId`, where the backend's [check for a repeated event id](#the-duplicate-rule) keeps it from happening twice.

Pass `takeOver` only where a person chose this window.

- From a click on "Link this window".
- On load, in an application that opens each case in a window of its own: the window that just opened is the one its user works in, so it calls `connect({ interactive: false, takeOver: true })`.
  The window of the case before it then shows that it is no longer linked.
- Never from `onState`, in answer to `replaced` or `linked-elsewhere`.

In an application with a worklist window beside a viewer window, only the window that holds the report should connect.
The other one does not call `connect` at all, so that it neither holds the link nor asks for it.

A [reload](#reload) is not a takeover, and its one known limit is a copy of the tab that takes over as it loads.

Whether one linked window at a time fits is the part we are least sure of, and [the README](../README.md#feedback) asks for views on it.

A machine that several people are signed in to at once supports one running Roy at a time, whatever the number of windows, as [hub address](../spec/protocol.md#hub-address) explains.

## The log

Pass `log` to `connect` to follow what the client does, as in `log: (entry) => console.debug("roy", entry)`.
An entry is `{ what, name, id, status }`, with event names, ids and statuses, and never the contents of a message.

## Allowed origins

Roy's hub answers only the origins on its list.
RadOverlay manages that list, and there is no way for a subscriber to add itself.
To have an origin added, ask RadOverlay, and name each origin exactly, with its scheme, hostname and port, including the ones for staging.

The hub compares whole origins.
Whether the list will take patterns, for a product that has one hostname per site, is not decided.

The stand-in hub allows every `http://localhost` and `http://127.0.0.1` origin, on any port, and each origin named with `--origin`.

## Testing without Roy Desktop

Roy Desktop's hub is not released yet, so the [stand-in hub](../README.md#stand-in-hub) is the only hub to test against.
It plays Roy's side, and its prompt stands in for the report editor.

### By hand

Start the stand-in with `pnpm run hub`, connect a page served from `http://localhost`, and drive Roy from the prompt.
The [example page](../example/README.md) is such a page, and a complete subscriber in one file.

The stand-in must run on the machine where the browser runs, since the page reaches it at `127.0.0.1`.
With a remote development machine, a container or WSL, forward port 44769 to it.

### Against a scenario

The stand-in can check a page against a [scenario](../scenarios/README.md#replaying-a-scenario-against-a-page).
`pnpm run hub --scenario 04-draft-saved` plays Roy's side of that scenario, says what the page should do at each step, and reports where the page diverged.
It then exits with 0 when the page followed the scenario and with 1 when it diverged, so a browser test can drive the page and a CI job can rely on the exit code.
The stand-in needs no terminal for that.

### In Node

The client runs in Node, which is enough to test a subscriber's own handlers and backend calls without a browser.
`startHub` from `src/hub/hub.ts` starts the stand-in in the same process, and `nodePage` from `src/client/node.ts` gives the options that stand in for a browser page.
Both need Node 26, and `startHub` needs the `ws` package, which `pnpm install` in this repository provides.
Node runs the `.ts` files as they are, except under a `node_modules` directory, so keep the copy elsewhere.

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

`nodePage(origin)` gives a `fetch` and a `WebSocket` that send the `Origin` header, which Node leaves out and the hub requires.
Its `WebSocket` also hands over each message in a turn of its own, as a browser does, so that no event reaches the client before `connect` has resolved.
With Node's own `WebSocket` an event right behind the subscription's confirmation would arrive earlier, and call `onReport` before the page has its link.
It also gives a key store and a tab storage in memory, and a granted permission.
Pass the same object to a second `connect` to act as the same tab after a reload.

`startHub` approves every pairing unless told otherwise, so the `connect` above pairs by itself.
[The README](../README.md#in-a-test) lists its options and the controls it returns, such as `hub.setStatus("sign")`, `hub.retry()` and the failures under `hub.fail`.

In Node nothing hides the hub's answers.
An origin that the hub does not allow ends in `stopped` with `hub-error`, where a browser would show `unreachable`.

## Versions and stability

Nothing here is stable.
There are no releases and no version numbers to depend on, and the client's interface and the protocol may both change with any commit.

The protocol has a version handshake, for later.
The client sends the versions it speaks when it pairs, the hub chooses one, and each session answer names it.
This document describes version 0, the only one.
When Roy and a client share no version, the link stops with `no-shared-version`.

What that will promise is not decided: for how long Roy will speak an older version, and whether Roy or the subscriber is expected to update first.
A subscriber's client stays in the field for as long as its vendor's release does, so we would like to hear what you need.
