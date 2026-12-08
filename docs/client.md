# Using the client

This page is a guide for a developer who connects a web application, the subscriber, to Roy.
The [protocol](../spec/protocol.md) describes the wire, and [browser access to loopback](browser.md) has the browser rules that the client follows.
The client is experimental, and its interface may change.

## Loading the client

The client is the TypeScript under `src/client`, and `src/client/index.ts` is its one entry file.
It has no dependencies, and uses only what a browser provides: `fetch`, `WebSocket`, Web Crypto and IndexedDB.
It is not published as a package yet.
Its syntax is erasable, so a bundler can import it as it is, and any tool that strips types can serve it to a browser.
The [example's server](../example/server.ts) does the latter with Node alone.
The page must be a secure context, which a public HTTPS page and a local `http://localhost` page both are.

```ts
import { connect, Refusal } from "./roy-fhircast/src/client/index.ts";
```

## Connecting

```ts
const link = await connect({
  app: { name: "Example Worklist", version: "1.0.0" },
  user: { name: "Kim Example", email: "kim@example.org" },
  interactive: false,
  onState: (state) => showStatus(state),
});

connectButton.addEventListener("click", () => void link.connect());
```

`app` is the subscriber, which Roy names in its pairing prompt.
`user` is who is signed in to the subscriber, which Roy shows beside its own user.

The first connection needs a click, for two reasons.
The browser may ask the user for permission to reach Roy, and Roy asks the user to approve the website, which is the pairing.
With `interactive: false` the client connects on page load only when neither prompt would appear, and otherwise stops and waits.
A page served from `http://localhost` or `http://127.0.0.1` is never held back for the browser's permission, as [browser access to loopback](browser.md) explains.
`link.connect()` from a click then goes ahead, and so does `connect` without `interactive: false`.

`connect` resolves once the first attempt has ended, however it ended, and does not reject for anything a user can cause.
The outcome is in `link.state`, and each later change arrives through `onState`.
Once connected, the client reconnects on its own when the connection is lost.

`link.disconnect()` closes the connection.
`link.forgetPairing()` also deletes the stored pairing, so that the next connection pairs again.

## States

A state is an object with a `status`.
Show a "Connect to Roy" button in every state that waits for the page.

| `status`            | Meaning                                                                                     | Waits for the page |
| ------------------- | ------------------------------------------------------------------------------------------- | ------------------ |
| `connecting`        | An attempt is under way.                                                                    | No                 |
| `pairing`           | Roy shows a prompt that names the website, and the user has yet to approve it.              | No                 |
| `connected`         | Carries `user`, who is signed in to Roy, `app`, which describes Roy, and `protocolVersion`. | No                 |
| `reconnecting`      | The connection was lost, and the client tries again, waiting longer each time.              | No                 |
| `pairing-needed`    | There is no pairing yet, and making one needs a click.                                      | Yes                |
| `permission-needed` | The browser may ask for permission to reach Roy, which needs a click.                       | Yes                |
| `permission-denied` | The browser, or a policy, blocks the page from reaching Roy.                                | Yes                |
| `unreachable`       | Roy did not answer. Carries `permission`.                                                   | Yes                |
| `stopped`           | Carries `reason`.                                                                           | Yes                |

In `unreachable`, a `permission` of `granted` means that Roy is not running.
With `prompt` the browser may also have blocked the call, and cannot say which.
An origin that is not on Roy's list of allowed origins looks the same, because the browser hides the hub's refusal from the page.

| `reason` of `stopped` | Meaning                                                   |
| --------------------- | --------------------------------------------------------- |
| `disconnected`        | The page called `link.disconnect()`.                      |
| `pairing-denied`      | The user declined the pairing in Roy.                     |
| `pairing-timed-out`   | Nobody answered Roy's pairing prompt in time.             |
| `wrong-hub-proof`     | Something other than Roy is listening at the hub address. |
| `no-shared-version`   | Roy and the client share no protocol version.             |
| `hub-error`           | The hub gave an answer that the client has no rule for.   |

```ts
function showStatus(state: LinkState) {
  const waiting = !["connecting", "pairing", "connected", "reconnecting"].includes(state.status);
  connectButton.hidden = !waiting;
  statusLine.textContent =
    state.status === "connected" ? `Roy: ${state.user.name}` : `Roy: ${state.status}`;
}
```

## Opening and closing a report

Tell Roy which case is on screen with named facts.
The client writes each fact to its place in the FHIR resources, as [case facts](../spec/protocol.md#case-facts) lists.

```ts
await link.openReport({
  report: { id: "report-1", status: "partial", text: "Existing draft text." },
  patient: { id: "TEST-0001", name: "Test Patient", birthDate: "1970-01-01", sex: "other" },
  studies: [
    { accession: "ACC-0001", modalities: ["CT"], description: "CT chest", reasonForExam: "Cough" },
    { accession: "ACC-0002", modalities: ["CT"], description: "CT abdomen" },
  ],
  facts: [{ label: "Referring physician", value: "Dr. Example" }],
});
```

`report.id` is the subscriber's own id for the report, 1 to 64 letters, digits, hyphens and dots.
`report.status` is the status the subscriber has stored, and may be left out when nothing is written yet.
`report.text` is the existing report text, if there is any.
A report that covers several accessions lists each as a study.

`openReport` replaces whatever report was open before, so there is no need to close in between.
It may be called while the link is not connected: the client remembers the case and publishes it once connected.
The promise resolves when the hub has accepted the open, or when a later call replaced this one first.
It rejects when the facts are not valid, and with a `HubError` when the hub refuses the open.

```ts
await link.closeReport();
```

Call `closeReport` when the case leaves the screen without a sign.
After a sign, or another status change, the client closes the report itself.
`link.report` is the report that the link has open at the hub, or undefined.

## Storing drafts

Roy sends the full report text as a draft, as often as it chooses.

```ts
link.onReportText(async (text, meta) => {
  await saveDraft(meta.reportId, text);
});
```

When the handler resolves, the client tells Roy that the draft is stored.
When it throws, the client tells Roy that storing failed, with the error's message.
Drafts are handled one at a time, in the order Roy sent them.
Without a handler the client answers that the draft was received only.
Roy waits 10 seconds for an answer, so a handler should not take longer.

## Performing a sign

Roy offers four actions that change the status of the report: `sign`, `preliminary`, `addendum` and `discard`.
The subscriber performs the action under its own session.

```ts
link.onReportStatus(async (action, meta) => {
  if (action === "discard") return discardReport(meta.reportId, meta.eventId);
  const outcome = await signReport(meta.reportId, action, meta.text ?? "", meta.eventId);
  if (outcome === "locked") throw new Refusal("The report is locked by another user.");
});
```

`meta.text` is the full report text, left out only on a discard.
Resolve only once the report is stored and queued for delivery.
The client then tells Roy that the action is done, and closes the report with the new status.
Throw to tell Roy that the action failed.
Roy shows the message of the error to the radiologist, so write it for a person and keep patient data out of it.
A `Refusal` says that the subscriber declined, and any other error says that it failed.

### The duplicate rule

Roy may send the same action again when it saw no answer, with the same `meta.eventId`.
The subscriber's backend must treat a second request under the same event id as a duplicate, and answer it as it answered the first.
A retried sign must never create two final reports.

The client helps for as long as the page lives.
It does not run the handler again for an event id whose handler resolved, and it never runs two handlers at once.
It does run the handler again for an event id whose handler threw, because that is how a user retries a failed sign.
A page that was reloaded has no such memory, which is why the backend must check.

## Errors

```ts
link.onSyncError((error) => {
  showWarning(error.diagnostics ?? "Roy reported a problem.");
});
```

A `syncerror` says that another participant on the topic refused or failed, or lost its connection.
It carries `diagnostics`, a short reason for a person, and names the event and the subscriber when they are known.

Pass `log` to `connect` to follow what the client does.
It receives event names, ids and statuses, and never the contents of a message.

```ts
const link = await connect({ app, user, log: (entry) => console.debug("roy", entry) });
```

## Trying it without Roy Desktop

The [stand-in hub](../README.md#stand-in-hub) plays Roy's side.
Start it with `pnpm run hub`, connect a page served from `http://localhost`, and drive Roy from its prompt.
The [example page](../example/README.md) is such a page, and a complete subscriber in one file.

The stand-in can also check the page against a [scenario](../scenarios/README.md#replaying-a-scenario-against-a-page).
`pnpm run hub --scenario 04-draft-saved` plays Roy's side of that scenario, says what the page should do at each step, and reports where the page diverged.
