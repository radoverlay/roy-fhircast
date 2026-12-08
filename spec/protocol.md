# Protocol

This is the protocol between Roy and a subscriber.
It is a draft, and any part of it may change.

It implements a subset of [FHIRcast 3.0.0](https://fhircast.hl7.org/) and follows the [IHE IRA](https://profiles.ihe.net/RAD/IRA/) events where practical.
It does not claim conformance to FHIRcast or IRA.
[Deviations from FHIRcast](#deviations-from-fhircast) lists the differences.

The [scenarios](../scenarios/README.md) are the precise contract.
Each is one expected exchange as a JSON file, and the stand-in hub and the client are both tested against them.
This document explains the design and states the rules that a scenario cannot show.
A name such as `06-sign-retried` refers to the file `scenarios/06-sign-retried.json`.

## Model

- **Hub**: the FHIRcast hub.
  Roy Desktop runs it on the radiologist's machine.
- **Subscriber**: a web application that connects to the hub from the browser, such as a PACS, RIS or worklist.
- **Roy**: the report editor.
  It shares a process with the hub, so it publishes and receives events without the network.
- **Client**: the browser library in this repository, which a subscriber uses to speak this protocol.

|                                 | Roy                                     | Subscriber                                                            |
| ------------------------------- | --------------------------------------- | --------------------------------------------------------------------- |
| Case                            | Follows the open report.                | Publishes open and close. On open, includes any existing report text. |
| Report text                     | Publishes drafts.                       | Stores each draft and answers when it is saved.                       |
| Sign, prelim, addendum, discard | Offers the actions. Publishes a status. | Performs it under its own session, answers, then closes the report.   |

The subscriber is the system of record.
Patient data moves only between the subscriber's page and Roy on the same machine.
Message contents are patient data, and neither side logs them.

A topic has one subscription at a time, and one report open at a time.

## Hub address

The hub listens at `http://127.0.0.1:44769`, with WebSockets at `ws://127.0.0.1:44769`.
The port is fixed, and there is no TLS, since the hub is reachable only on loopback.
On every request, and on the WebSocket upgrade, the hub checks two headers and answers 403 when either fails.

- `Host` must be `127.0.0.1:44769`, which stops DNS rebinding.
- `Origin` must be present and on the hub's list of allowed origins, which RadOverlay manages.

The hub answers CORS preflights with the exact origin, the allowed methods, and the headers `authorization, content-type`.
It refuses a request body or a frame over 1 MiB.

These checks defend against other websites.
They do not defend against another program on the same machine, which can send any `Origin` and can listen on the port itself while Roy is not running.
[What the proofs show](#what-the-proofs-show) says what follows from that.

On a machine that several users are signed in to at once, such as a remote desktop server, every session shares the loopback address.
A hub refuses a connection from another user's session, and such a machine supports one running Roy at a time.
The stand-in hub does not make this check.

A page served from a public address needs the browser's permission to reach loopback, as [browser access to loopback](../docs/browser.md) describes.

## Pairing and session

These endpoints are specific to this protocol and replace the SMART on FHIR launch.
Requests and answers are JSON.
This design has not had an independent security review.

### Pair

Once per browser and origin.

1. The subscriber sends `POST /pair` with `{ client: { name, version }, protocolVersions: [0] }`.
2. Roy shows a prompt that names the website by its origin, which the page cannot choose.
   The request stays open until the user decides.
3. If approved, the hub answers `200 { pairingId, secret }`, where `secret` is 32 random bytes as base64url without padding.
   It answers 403 if denied, 408 with no decision in time, and 400 when `protocolVersions` holds no version it supports.
4. The client imports the decoded secret as a non-extractable HMAC-SHA-256 key and stores it in IndexedDB with the `pairingId`.

A non-extractable key cannot be read back out of IndexedDB, and that is all it gives.
The secret crosses the page's script once, in the pairing answer.
A script in the page can use the stored key, or ask for a pairing of its own, which Roy's prompt shows under the same origin.

A pairing belongs to the origin that made it, and to any other origin its `pairingId` is unknown.
A new pairing does not replace an earlier one of the same origin, since the hub cannot tell a second browser from one browser that pairs again.
So an earlier pairing stays valid until Roy forgets it.

### Start a session

On every page load.

1. The subscriber sends `POST /session` with `{ pairingId, clientNonce }`.
   The hub answers `{ hubNonce, hubProof }`.
2. The client verifies `hubProof`.
   If it is wrong, something else is listening on the port, and the client stops.
3. The subscriber sends `POST /session/confirm` with `{ pairingId, hubNonce, clientProof, user }`.
   The hub answers `{ "hub.url", "hub.topic", access_token, expires_in, protocolVersion, user, app }`.

The hub answers 401 to a `pairingId` that it does not know for this origin, in either request, and to a `clientProof` that does not verify.
A `hubNonce` works once and for 60 seconds, and a confirm that fails spends it.
The hub answers 401 to a `hubNonce` that it did not issue for that pairing, has already seen, or issued more than 60 seconds ago.

`access_token` is the bearer token for subscribe, publish and get current context, and `expires_in` is its lifetime in seconds.
The token and the socket address of a subscription work only from the origin that obtained them.
The hub has one topic per Roy session.
`user` is `{ name, email }` in both directions: each side sends who is signed in, in terms a person would recognize, and shows the other's.
A mismatch blocks nothing in this version.
`app` describes Roy, as `client` in the pair request describes the subscriber.
`protocolVersion` is the version that the hub chose from the `protocolVersions` of the pair request.
This document is version 0.

Every string that a page sends, such as `client` and `user`, is the page's choice.
Roy shows them as plain text, with control characters removed and long values cut.

### Proofs

Each nonce is 32 random bytes as base64url without padding, which is 43 characters.
The hub answers 400 to a `clientNonce` of any other shape, so that no nonce can hold the `\n` that separates the parts of a proof.
A proof is an HMAC-SHA-256 under the pairing secret, as base64url without padding, over the UTF-8 bytes of four parts joined by `\n`.

```
hubProof    = HMAC-SHA-256(secret, "hub\n" + clientNonce + "\n" + hubNonce + "\n" + origin)
clientProof = HMAC-SHA-256(secret, "client\n" + clientNonce + "\n" + hubNonce + "\n" + origin)
```

The nonces go in as the base64url strings that were sent, not as decoded bytes.
`origin` is the serialized origin exactly as the browser sends it in the `Origin` header, such as `https://pacs.example.org`.
The hub compares proofs in constant time.

### When the hub answers 401

A 401 to the confirm request may only mean a spent nonce, so the client runs the exchange once more from the start.
A 401 to `POST /session`, or to the second confirm, means that the hub does not know the pairing.
The client then follows these rules, on page load, on a reconnect and when a token is renewed (`02-session-unknown-pairing`, `02-session-pairs-again-on-request`).

1. The client keeps the stored key and does not pair.
   It tells the page that Roy no longer recognizes this browser.
2. Only a request from the user after that, such as a click, makes the client pair again.
3. The client replaces the stored key once the new pairing has succeeded.
   A pairing that is denied or times out leaves it in place.
4. A session that later succeeds under the stored pairing resets this: the next 401 is again told to the page first.

The client never pairs on its own, since a pairing raises a prompt in Roy and a 401 does not show who answered.

### What the proofs show

`hubProof` shows that whatever answered holds the pairing secret, and `clientProof` shows the same of the page.
So a session under a stored pairing reaches the Roy that the user paired with, and not something else that listens on the port.

The proofs show nothing about a pairing itself.
`POST /pair` is answered by whatever listens on the port at that moment, so a first pairing, and every new one, trusts the listener.
A 401 can come from anything too.
A program on the same machine that listens on the port while Roy is not running can answer 401 to a session, and then answer the pair request itself, with no prompt in Roy.
The page would pair with that program and send it the open report.

This protocol does not defend against that program.
The rules for a 401 only make that path need the user: a paired page never pairs again unless its user asks, after being told that Roy no longer recognizes the browser.
That notice is the only defence on this path.
A page must show it in words that say what changed and what to check: the user should connect again only if Roy itself then asks to approve the website.

## FHIRcast subset

`hub.url` is `http://127.0.0.1:44769/hub`.

| Request                                                                 | Primitive           |
| ----------------------------------------------------------------------- | ------------------- |
| `GET {hub.url}/.well-known/fhircast-configuration`                      | Configuration       |
| `POST {hub.url}` with `Content-Type: application/x-www-form-urlencoded` | Subscribe           |
| `POST {hub.url}` with `Content-Type: application/json`                  | Publish             |
| `GET {hub.url}/{hub.topic}`                                             | Get current context |

Configuration needs no token.
The other three carry `Authorization: Bearer {access_token}`, and the hub answers 401 without a valid token.
It answers 400 to a request that it cannot read or that names another topic (`09-requests-refused`).

The events are `DiagnosticReport-open`, `DiagnosticReport-update`, `DiagnosticReport-close` and `syncerror`, and the configuration lists them under `eventsSupported`.
Event names compare without regard to case.
Both sides ignore frames, event names and fields that they do not know, and a subscriber answers an event with an unknown name with 202 (`09-unknown-from-hub`, `09-unknown-from-subscriber`).

### Subscribe

The subscriber sends a form-encoded `POST` to `hub.url` with `hub.channel.type=websocket`, `hub.mode=subscribe`, `hub.topic` and `hub.events`, the event names joined by commas.
The hub answers 202 with an unguessable WebSocket address.

```json
{ "hub.channel.endpoint": "ws://127.0.0.1:44769/hub/ws/3f0c1f7e-8a8b-4f0e-9c56-6f1d2b7a9e44" }
```

The address is the credential, so the socket carries no token.
It accepts one socket, within 5 seconds of the answer, and the hub answers 404 to an upgrade on an address that is unknown, already used, or older than that.
The first frame on the socket confirms the subscription, with `"hub.mode": "subscribe"`, `hub.topic`, `hub.events` and `hub.lease_seconds`.
The hub then resends the current open event, if there is one, as first broadcast: the same `id` and the `context.versionId` of the open.
The subscription lasts as long as the socket, and the lease is not enforced.

When the hub ends a subscription, it sends a frame with `"hub.mode": "denied"`, the same `hub.topic` and `hub.events`, and an optional `hub.reason`, then closes the socket.
It does so when the Roy session ends, when Roy forgets the pairing that the subscription was made under, and when another subscription replaces this one.
Forgetting a pairing also ends its tokens and its unused socket addresses.

### One subscription

A topic has one subscription at a time, whichever window or website it comes from.
A subscription begins with the hub's 202, not with the socket.
It ends when its socket ends, when the hub ends it, or when its address was not opened within the 5 seconds.

While a subscription exists, the hub answers 409 to another subscribe request (`11-second-window-refused`).

```json
{ "roy.reason": "taken", "hub.reason": "The topic already has a subscription." }
```

The subscription in the way may be the client's own, from before a reload or a lost socket that the hub has not seen end yet.
So a client that is refused waits 500 milliseconds and asks once more.
If it is refused again, it tells the page that Roy is linked in another window and stops trying (`07-reload-before-socket-closes`, `07-reconnect-before-socket-closes`).

A subscribe request with the field `roy.takeover=true` replaces whatever subscription exists.
This takeover is the page's choice, and the client never asks for one on its own.
The hub ends the earlier subscription before it answers, with a `denied` frame that carries `"roy.reason": "replaced"` (`11-take-over`).

The client of a replaced subscription stops, tells the page, and no longer has its report open.
It does not connect again on its own, since two windows would then take the link from each other without end (`11-replaced-window-stays-away`).

A takeover changes nothing else at the hub.
The open report stays open, and the new subscription is sent the open event like any other.
An update that the earlier subscription had not answered is treated as if its socket was lost: it is left to the 10 seconds, and a retry reaches the new subscription (`11-take-over-mid-sign`).

### Delivery and answer

The hub sends each event on the socket as `{ timestamp, id, event }`.
The subscriber answers on the socket with `{ id, status }`, within 10 seconds.

The status is 200 when the subscriber acted on the event, and 202 when it only received it and does not act on it.
It is 409 for a refusal, another 4xx for an event that it cannot read, and 5xx for a failure.
Send `status` as a number, and accept a number or a string.
Any 2xx is success and anything else is a failure.

A failure may carry `message` beside `id` and `status`, a short reason that Roy shows to its user.
A subscriber sends only a reason that its own code wrote for that reader, with no more patient data than the user needs.
An unexpected error, such as one from its backend, may hold patient data, so the subscriber answers 500 with a fixed text instead.

After 10 seconds the hub treats the event as unanswered and tells Roy.
It keeps the subscription and does not send the event again on its own.
An answer that arrives later still counts for a status change.

### Publish

The subscriber sends a JSON `POST` to `hub.url` with the same `{ timestamp, id, event }` envelope, under an `id` that it makes.
The hub answers 202, then broadcasts the event under the same `id` to the topic's subscription, which is usually the sender's own.
A subscriber answers the broadcast of its own event with 200, and an open or a close that it did not publish with 202.
Publishing needs a token and no subscription.

The hub answers 400 to an open or a close that lacks `report`, `patient` or a `study`, each a resource of its type with an `id`.
It does not check the [required fields](#required-fields), which are the publisher's duty.
It answers 403 to an update from a subscriber, since only Roy publishes updates (`08-update-from-subscriber`).
It answers 409 to a close that names a report other than the open one (`08-close-other-report`).
It broadcasts nothing for an event that it rejects.

### DiagnosticReport-open

Published by the subscriber when a case opens.
The context holds `report`, `patient`, and one `study` per accession.

```json
{
  "timestamp": "2026-01-15T14:02:11.000Z",
  "id": "0d4c9998-3a6f-4d2e-9a3f-6b1f0c2e7a10",
  "event": {
    "hub.topic": "7f2a1c0e-55b1-4a0c-8f37-2f0d9a6f4b21",
    "hub.event": "DiagnosticReport-open",
    "context": [
      { "key": "report", "resource": { "resourceType": "DiagnosticReport", "id": "report-1" } },
      { "key": "patient", "resource": { "resourceType": "Patient", "id": "patient-1" } },
      { "key": "study", "resource": { "resourceType": "ImagingStudy", "id": "study-1" } }
    ]
  }
}
```

The resources are abbreviated here, and [report content](#report-content) gives their fields.
The report's `status` is the status that the subscriber has stored, or `registered` when nothing is written yet.
Its `presentedForm` holds the existing report text, if there is any.

An open replaces whatever was open before, with no close implied or sent.
If it names the report that is already open, the hub keeps the shared content, and a status change of that report stays as it was.

A subscriber lets go of its report when an open that it did not publish names a different report, or a close that it did not publish names its report.
From then on it answers 202 to updates for that report and publishes no close for it.

### DiagnosticReport-update

Published by Roy, and only by Roy, to send report text or a status.
Every update carries the report's `status`, and its full text except on a discard.
A `partial` update is a draft and leaves the case open.
The other statuses are [status changes](#confirming-a-status-change).

The `event` of an update, in the same envelope as an open:

```json
{
  "hub.topic": "7f2a1c0e-55b1-4a0c-8f37-2f0d9a6f4b21",
  "hub.event": "DiagnosticReport-update",
  "context.versionId": "b9574cb0-e9e4-4be3-9957-3bcb4a6e1a2c",
  "context.priorVersionId": "efcac43a-ad37-4d2b-b9d4-4b2a0a1e5f4e",
  "context": [
    { "key": "report", "reference": { "reference": "DiagnosticReport/report-1" } },
    { "key": "patient", "reference": { "reference": "Patient/patient-1" } },
    {
      "key": "updates",
      "resource": {
        "resourceType": "Bundle",
        "type": "transaction",
        "entry": [
          {
            "request": { "method": "PUT", "url": "DiagnosticReport/report-1" },
            "resource": { "resourceType": "DiagnosticReport", "id": "report-1" }
          }
        ]
      }
    }
  ]
}
```

The report to act on is the Bundle entry whose resource is a `DiagnosticReport` with the `id` that the `report` reference names.

The subscriber handles updates one at a time, in the order they arrive (`04-draft-second-before-first-answered`).
It answers 200 to a draft once the text is stored.
It answers 202 to an update for a report that it does not have open, which includes a report whose close it is about to publish (`08-update-for-another-report`).

### DiagnosticReport-close

Published by the subscriber when the case leaves the screen or a status change completes.
It has the same context as an open.
The report carries the status that the subscriber has stored, and needs no `presentedForm`.
A close that completes a status change [names the status event](#confirming-a-status-change).

After the broadcast the hub drops the context and the shared content.
A close wins over edits that Roy has not published yet, and Roy does not open the report again (`10-close-with-unsent-edits`).

### Content versions and current context

The hub assigns a `context.versionId` at open and on every update, and adds it to the event that it broadcasts.
An update also carries the earlier version as `context.priorVersionId`.
A version is an opaque string.
A subscriber sends no version in the events that it publishes.

A subscriber holds the version of the latest event that it received for its report.
A `context.priorVersionId` other than that version shows that it missed an event.
It then calls get current context, as it does after a reconnect.

The answer is `{ "context.type": "DiagnosticReport", "context.versionId", context }`.
Its context holds the `report`, `patient` and `study` resources of the open event, unchanged, and one more entry under the key `content`.
That entry is a `Bundle` of type `collection` with the report as of the latest update, and no `entry` before the first one.
With no report open, the hub answers `{ "context.type": "", "context": [] }`.

The subscriber takes `context.versionId` from the answer as the version it holds.
It does not act on the `content` Bundle: every update carries the full status and text, and Roy publishes again whatever still needs an answer.
If the answer names another report, or none, the subscriber's report is no longer open, and the subscriber does not open it again on its own.

### syncerror

Its context holds one `OperationOutcome` under the key `operationoutcome`, with one issue.

```json
{
  "severity": "warning",
  "code": "processing",
  "diagnostics": "The report could not be stored.",
  "details": {
    "coding": [
      {
        "system": "https://fhircast.hl7.org/events/syncerror/eventid",
        "code": "5b0f6f0a-91c5-4a55-8a0e-0c6f3f1e2d77"
      }
    ]
  }
}
```

The coding names the event that the error is about.
Two more may follow, under `.../syncerror/eventname` and `.../syncerror/subscriber`, the latter with the `client.name` that the subscriber paired under.
`diagnostics` is a short reason for a person and holds no patient data.

A subscriber may publish one for a status event that it could not perform (`06-sign-fails-by-syncerror`).
The hub sends none of its own, since Roy shares its process and sees each answer directly.
A `syncerror` that names a draft changes nothing for Roy.
A subscriber answers a `syncerror` with 200.

## Report content

Resources are FHIR R4.

### Required fields

| Resource           | Required                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `DiagnosticReport` | `id`, `status`, `code`, `subject`, at least one `identifier`, and `imagingStudy` references |
| `ImagingStudy`     | `id`, at least one `identifier`, `status`, `subject`                                        |
| `Patient`          | `id`, at least one `identifier`. Name, sex and birth date when known                        |

`DiagnosticReport.code` is LOINC 19005-8.
The report in an update carries `id`, `status`, `code`, `subject` and the text.
A report may cover several accessions: the open carries one `study` for each, and `imagingStudy` lists them all (`03-open-several-studies`).

### Case facts

The client takes named arguments for the known facts and writes each to its standard place.

| Fact                          | Place                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------- |
| Patient id                    | `Patient.identifier`, typed `MR` from `http://terminology.hl7.org/CodeSystem/v2-0203` |
| Patient name, birth date, sex | `Patient.name[].text`, `Patient.birthDate`, `Patient.gender`                          |
| Accession                     | `ImagingStudy.identifier`, typed `ACSN` from the same system                          |
| Study instance UID            | `ImagingStudy.identifier`, system `urn:dicom:uid`, value `urn:oid:<uid>`              |
| Modality                      | `ImagingStudy.modality`, system `http://dicom.nema.org/resources/ontology/DCM`        |
| Study description             | `ImagingStudy.description`                                                            |
| Procedure                     | `ImagingStudy.procedureCode[].text`                                                   |
| Reason for exam               | `ImagingStudy.reasonCode[].text`                                                      |
| Order comments                | `ImagingStudy.note[].text`                                                            |
| Study start, date and time    | `ImagingStudy.started`                                                                |
| Report id                     | `DiagnosticReport.id` and `DiagnosticReport.identifier`                               |

The report id must be a valid FHIR `id`: 1 to 64 letters, digits, hyphens and dots.
The `id` of the `Patient` and of each `ImagingStudy` is local to the context, and the client makes them up as `patient-1`, `study-1`, `study-2` and so on.
References use the relative form, such as `Patient/patient-1`.
`ImagingStudy.status` is `available`.

Any other fact goes as a label and a value, in one extension on the `DiagnosticReport`.

```json
{
  "url": "https://radoverlay.com/fhir/StructureDefinition/case-fact",
  "extension": [
    { "url": "label", "valueString": "Referring physician" },
    { "url": "value", "valueString": "Dr. Example" }
  ]
}
```

### Report text

The text is in `DiagnosticReport.presentedForm`, as one `Attachment` with `contentType: "text/plain; charset=utf-8"` and the text as base64 in `data`.
It is plain text, with lines separated by `\n`.

### Report status

| Action               | `DiagnosticReport.status`                    |
| -------------------- | -------------------------------------------- |
| Save without signing | `partial`                                    |
| Preliminary sign     | `preliminary`                                |
| Sign                 | `final`                                      |
| Sign an addendum     | `amended`. Receivers also accept `appended`. |
| Discard              | `cancelled`                                  |

## Confirming a status change

Sign, preliminary sign, addendum and discard follow the same rules.
A mistake here signs a report twice or loses a sign, so this section is exact.

### The normal path

1. Roy publishes an update with the new status and the full report text.
2. The subscriber answers 200 only once the report is stored and queued for delivery.
   This is the confirmation, and Roy shows the report as signed.
3. The subscriber then publishes `DiagnosticReport-close`.
   Its report carries the stored status, and one extension that names the status event by its `id`.

```json
{
  "url": "https://radoverlay.com/fhir/StructureDefinition/status-event",
  "valueString": "5b0f6f0a-91c5-4a55-8a0e-0c6f3f1e2d77"
}
```

A close for any other reason, as when the case leaves the screen, carries no such extension.
While a status change is pending, Roy publishes nothing else for the report, neither a draft nor a second status change (`05-sign-confirmed`, `06-sign-one-at-a-time`).

### How a status change ends

| It ends            | When Roy receives                                        | What Roy shows                                  | What Roy may publish for that report                  |
| ------------------ | -------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------- |
| Confirmed          | A 200 to the status event, or a close that names it      | Signed.                                         | Nothing more, until the report is closed.             |
| Failed for certain | An error status, or a `syncerror` that names the event   | Sign failed, with the reason. The case stays.   | Drafts, a [retry](#retry), a change under a new `id`. |
| Failed for certain | A 202, or no subscriber, on the first publication        | Sign failed: no subscriber has the report open. | The same.                                             |
| Not confirmed      | None of these within 10 seconds                          | Sign not confirmed. Roy offers a retry.         | Only a retry of that status event.                    |
| Closed without it  | Any other close, or an open of another report, meanwhile | Sign not confirmed, and the case is closed.     | Nothing, and there is no retry.                       |

### What confirms

A 200 to the status event confirms it, also when it arrives after the 10 seconds or after a failure (`06-sign-late-answer`).

A close that names the status event confirms it with no 200 seen: the answer was lost, and the close proves it.
It confirms even after the change failed or was not confirmed in time (`06-close-names-unanswered-addendum`).
Only the name counts.
The status in a close proves nothing, since the report may have had that status before, as on a second preliminary (`06-close-same-status-unnamed`, `06-close-names-another-event`).

This holds for every status event of the open report, not only the latest.
If Roy published a second status change after the first failed, and the subscriber performs the first after all, a 200 or a naming close confirms the first, and Roy publishes nothing more.

### What fails for certain

The subscriber answers an error status when the change fails (`06-sign-fails`).
It never answers 202 to a status change of a report that it has open.
A `syncerror` that names the status event fails it in the same way, and one that names no event fails the status change that is pending.
Roy shows the reason, and the case stays open.

A 202 says that the subscriber does not have the report open, so nobody acts on the update.
Roy never takes a 202 as a confirmation, and does not wait for the 10 seconds: the status change fails at once (`06-sign-received-only`).
An update that the hub could send to no subscription fails at once too.
A 202 to a draft says only that it arrived, not that it is stored.

### No answer in time

A status change with no answer in 10 seconds is unresolved: the subscriber may have performed it, or may yet (`06-sign-unanswered`).
The same holds when the subscriber lost its socket, or was replaced, before it answered.

Until it is resolved, Roy publishes nothing else for that report (`06-sign-unconfirmed-only-retry`).
A draft could land on a report that is signed by then.
A status change under a new `id` could make a second final report, which no check for a repeated `id` can catch.
Roy may only [retry](#retry) the same event.

Only four things resolve it: a 200, a close that names it, an error status, or a `syncerror` that names it.
A retry that ends because no subscriber has the report open does not, and neither does a `syncerror` that names no event.
Roy shows both as a failure and can still only retry.

### The case closes without the change

A close that names no event, or another one, says that the case closed without the change, whatever status it carries.
So does an open of another report.
Roy shows the status change as not confirmed and the case as closed, and there is no retry (`06-sign-closed-unanswered`).

A subscriber whose case leaves the screen while it performs a status change therefore holds its close back until the change has ended.
It then publishes a close that names the status event if the change succeeded, and a plain close otherwise (`06-sign-closed-while-performed`).

### After the confirmation

After a subscriber has answered 200 to a status change, it answers 409 to every later update for that report, until the report is closed.
It never passes such an update to its backend.
Otherwise a late draft could be stored as `partial` over a signed report.

Roy holds to the same rule from its side.
Once a status change is confirmed, Roy publishes nothing more for that report, whether or not the close has arrived (`06-nothing-after-confirmed`).
A page that reloads between its 200 and its close has forgotten the change, and would store a draft over the signed report.
An open of the same report does not lift the rule.
Only a close does, after which a new open starts afresh, as for an addendum.

### Retry

A retry is the same event again: the same `id`, `context.versionId` and `context.priorVersionId` (`06-sign-retried`).
So a subscriber checks for a repeated `id` before it compares versions.

Roy may retry a status change that failed or was not confirmed in time, while its report is open.

- An unresolved status change can be retried for as long as it is unresolved.
- One that failed for certain can be retried until Roy publishes a draft for the report.
  After a draft, the same event would bring back the earlier text, so Roy publishes a new status change with a new `id` (`06-sign-again-after-newer-draft`).
- An open of the same report, as after a reload, does not end the retry (`06-sign-retried-after-same-open`).

**The subscriber's backend must treat a repeated event `id` as a duplicate**: it performs the change once, and answers a repeat as it answered the first.
A retried sign must never create two final reports.

The client helps only for as long as the page lives.
It answers 200 again to a repeated `id` whose handler succeeded, without running the handler, and makes sure that the close is published.
It runs the handler again for a repeated `id` that failed.
A repeat that arrives while the first is still being handled waits for it.

A page that was reloaded has lost that memory, and so has a window that took the link over.
A retried status event reaches the handler there again, under the same `id`, even when the page before had performed it.
Only the backend's check makes that safe.

## Reconnect, token expiry and reload

An open socket outlives its token.
When the hub answers 401 to a request that carries the token, the client starts a new session, without a new pairing, and sends the request once more (`07-token-expired`).

After a lost socket the client starts a new session, waiting longer after each failed attempt, and subscribes again.
The hub resends the current open event, and a client with a report open calls get current context.
A new session returns the same `hub.topic` for as long as the Roy session lasts.
A different `hub.topic` means that Roy restarted and the hub holds no context.
The client then publishes its open again, with the status and text that the subscriber has stored by then (`07-roy-restarts`).

An event that the subscriber was handling when the socket dropped stays unanswered, and the client does not answer it on the new socket (`07-drop-mid-draft`).
If a status change succeeds after the drop, the client still publishes the close that names it, which confirms the change.
A client that knows of the drop publishes the close once it is subscribed again (`07-drop-mid-sign`).
A client that has not noticed yet publishes it at once, with the token it holds, and a hub must accept both (`07-drop-unnoticed-mid-sign`).

A page that reloads loses its socket and its state without publishing a close, while the hub still holds its report.
A reload is not a takeover: the page subscribes like any other, as [one subscription](#one-subscription) describes.
The client keeps the `id` of its latest open event in the tab's `sessionStorage`.
When the hub resends an open event with that `id` after the reload, the client has that report open again, tells the page, and answers 200 (`07-reload`).
It takes back only the open event that this tab published, and answers any other with 202.
The client never closes a report on its own after a reload.
The page compares the report with what is on screen, and closes it or opens another.

## Deviations from FHIRcast

| Item                                           | What this protocol does                                                                               |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| SMART on FHIR launch and OAuth scopes          | Replaced by [pairing and session](#pairing-and-session).                                              |
| `wss://`                                       | FHIRcast says hubs should accept only `wss://`. This hub uses `ws://` on loopback.                    |
| Implied `Patient-open` and `ImagingStudy-open` | Not emitted.                                                                                          |
| Subscription lease                             | `hub.lease_seconds` is sent and not enforced. A subscription lasts as long as its socket.             |
| A subscriber that does not answer              | FHIRcast says the hub shall unsubscribe it. This hub keeps it, so that Roy can retry a status change. |
| Answer frame                                   | May carry `message` beside `id` and `status`.                                                         |
| Several subscribers on a topic                 | FHIRcast lets a hub have many. This hub has [one subscription](#one-subscription) per topic.          |
| A subscribe request while one is subscribed    | Refused with 409, unless it carries `roy.takeover`.                                                   |
| Subscribe request and `denied` frame           | The request may carry `roy.takeover`, and the frame `roy.reason`.                                     |
| Unsubscribe                                    | There is no `hub.mode` of `unsubscribe`. A subscriber ends its subscription by closing the socket.    |
| Renewing a subscription                        | Not offered. Each subscribe request gives a new address, which accepts one socket within 5 seconds.   |
| `syncerror` from the hub                       | Not sent. FHIRcast has a hub tell the other subscribers of one that failed or went away.              |
| An event name the hub does not know            | Accepted with 202 and not broadcast.                                                                  |
| Who may publish an update                      | Only Roy. A subscriber's update is answered 403.                                                      |
| `patient` in an update                         | Required, as a reference.                                                                             |
| Versions in open and close                     | A subscriber sends no `context.versionId` in an open or a close, and the hub does not expect one.     |
| Close confirms a status change                 | A close may name a status event in an extension, which FHIRcast does not define.                      |
| Answer statuses                                | A 202 to an update says that the subscriber does not have the report open.                            |
| The report's study list                        | Named `imagingStudy`, as in R4. FHIRcast's examples also use `study`.                                 |
| `appended` and `corrected`                     | An addendum is `amended`, and `appended` is accepted. `corrected` is left for a true correction.      |

## Not in this version

| Item                                                                        | Note                                                             |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `DocumentReference` content, such as worksheets                             | Would ride in the open event or an update. Needs a size rule.    |
| `Observation` and `ImagingSelection` content, and `DiagnosticReport-select` | Depends on a viewer exposing measurements.                       |
| Roy opening a report                                                        | The subscriber always opens.                                     |
| Accessions added or removed while a report is open                          | The studies are fixed by the open event.                         |
| Several reports open at once                                                | One open report per topic.                                       |
| Several subscribers on a topic, as for a worklist beside a PACS             | Deferred. The rules for combining their answers are not defined. |
| `UserLogout`, `UserHibernate`, `Home-open`                                  | No need yet.                                                     |
| A mismatch between the two signed-in users                                  | Shown by each side, and blocks nothing.                          |
| Report text in a format other than plain text                               | Every message names its content type, so one can be added.       |

## References

- [FHIRcast 3.0.0](https://fhircast.hl7.org/): [subscribing](https://fhircast.hl7.org/2-4-Subscribing.html), [receiving events](https://fhircast.hl7.org/2-5-ReceiveEventNotification.html), [publishing](https://fhircast.hl7.org/2-6-SendEventNotification.html), [get current context](https://fhircast.hl7.org/2-9-GetCurrentContext.html), [content sharing](https://fhircast.hl7.org/2-10-ContentSharing.html), [DiagnosticReport-open](https://fhircast.hl7.org/3-6-1-DiagnosticReport-open.html), [DiagnosticReport-update](https://fhircast.hl7.org/3-6-3-DiagnosticReport-update.html), [SyncError](https://fhircast.hl7.org/3-2-1-SyncError.html)
- FHIR R4: [DiagnosticReport](https://hl7.org/fhir/R4/diagnosticreport.html), [ImagingStudy](https://hl7.org/fhir/R4/imagingstudy.html), [Patient](https://hl7.org/fhir/R4/patient.html), [Bundle](https://hl7.org/fhir/R4/bundle.html)
- [IHE Integrated Reporting Applications](https://profiles.ihe.net/RAD/IRA/), trial implementation
- [Web Crypto](https://w3c.github.io/webcrypto/)
