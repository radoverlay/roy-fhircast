# Protocol

This document specifies the link between Roy and a subscriber.
It is a draft, and any part of it may change.

The link implements a subset of [FHIRcast 3.0.0](https://fhircast.hl7.org/) and follows the [IHE IRA](https://profiles.ihe.net/RAD/IRA/) events where practical.
It does not claim conformance to FHIRcast or IRA.
[Deviations from FHIRcast](#deviations-from-fhircast) lists where it deviates.

## Overview

### Terms

- **Hub**: the FHIRcast hub.
  Roy Desktop runs it on the radiologist's machine.
- **Subscriber**: a web application that connects to the hub from the browser, such as a PACS, RIS or worklist.
- **Roy**: the report editor.
  It shares a process with the hub, so it publishes and receives events without the network.
- **Client**: the browser library in this repository, which a subscriber uses to speak this protocol.

### Roles

```
Subscriber (browser page)                     Roy Desktop
+---------------------------+                 +---------------------------+
| subscriber code           |                 | report editor             |
|   |                       |   HTTP + WS     |   |                       |
| client                 <--+-- 127.0.0.1 ----+-> hub                     |
+---------------------------+                 +---------------------------+
        |                                               |
 subscriber backend                                Roy backend
```

|                                 | Roy                                     | Subscriber                                                            |
| ------------------------------- | --------------------------------------- | --------------------------------------------------------------------- |
| Case                            | Follows the open report.                | Publishes open and close. On open, includes any existing report text. |
| Report text                     | Publishes drafts.                       | Stores each draft and answers when it is saved.                       |
| Sign, prelim, addendum, discard | Offers the actions. Publishes a status. | Performs it under its own session, answers, then closes the report.   |
| Display                         | The editor.                             | Optionally a read-only view of the draft.                             |

The subscriber is the system of record.

Patient data moves only between the subscriber's page and Roy on the same machine.
Message contents are patient data, and neither side logs them.

A topic has one subscription at a time, so one window of one web application holds the link to Roy.
[One subscription](#one-subscription) has the rules.

## Hub address

The hub listens at `http://127.0.0.1:44769`, with WebSockets at `ws://127.0.0.1:44769`.
The port is fixed, with no fallback list.
There is no TLS, since the hub is reachable only on loopback.

On every request the hub checks that the `Host` header is `127.0.0.1:44769`, which stops DNS rebinding, and that `Origin` is on its list of allowed origins.
RadOverlay manages that list.
It answers 403 to a request that fails either check or has no `Origin`, and this covers the WebSocket upgrade too.
The hub answers CORS preflights with the exact origin, the allowed methods, and the headers `authorization, content-type`.
It answers 413 to a request whose body is over 1 MiB, and closes a socket that sends a frame over 1 MiB.
A request whose path it cannot parse is refused like any other unknown path, and must not end the hub.

These checks defend against other websites.
They do not defend against another program on the same machine, which can send any `Origin` it likes, and can listen on the port itself while Roy is not running.
[What the proofs show](#what-the-proofs-show) says what follows from that.

On a machine that several users are signed in to at once, such as a remote desktop server or a workstation with fast user switching, every session shares the loopback address.
A hub refuses a connection that comes from another user's session on the machine.
Such a machine supports one running Roy at a time, since there is one port.
The stand-in hub does not make this check, since Node has no way to ask who owns a local connection.

A page served from a public address needs the browser's permission to reach loopback.
[Browser access to loopback](../docs/browser.md) has the rules, which the client follows.

## Pairing and session

These endpoints are specific to this link and sit beside the standard FHIRcast ones.
They replace the SMART on FHIR launch.

This section is a draft and has not had an independent security review.

### Pair

Once per browser and origin.

1. The subscriber sends `POST /pair` with `{ client: { name, version }, protocolVersions: [0] }`.
2. Roy shows a prompt naming the website by its origin, which the page cannot choose.
   The request stays open until the user decides.
3. If approved, the hub answers `200 { pairingId, secret }`, where `secret` is 32 random bytes as base64url without padding.
   If denied it answers 403, and with no decision in time, 408.
   It answers 400 to a request it cannot read, or one whose `protocolVersions` holds no version it supports.
4. The client imports the decoded bytes as a non-extractable HMAC-SHA-256 key and stores it in IndexedDB with the `pairingId`.

A key that is not extractable cannot be read back out of IndexedDB, by the page or by a script injected into it later.
That is all it gives.
The secret crosses the page's script once, in the pairing answer, and a script in the page can use the stored key, or ask for a pairing of its own, which Roy's prompt shows under the same origin.
Clearing site data deletes the key, after which the browser has no pairing.

A new pairing does not replace an earlier one of the same origin.
Two browsers, or two profiles of one browser, each hold a pairing of their own for the same website, and the hub cannot tell them apart from one browser that pairs again.
So an earlier pairing, such as one whose key was cleared, stays valid until Roy forgets it.

### Start a session

On every page load.

1. The subscriber sends `POST /session` with `{ pairingId, clientNonce }`.
   The hub answers `{ hubNonce, hubProof }`.
2. The client verifies `hubProof`.
   A failure means something else is listening on the port, and the client stops.
3. The subscriber sends `POST /session/confirm` with `{ pairingId, hubNonce, clientProof, user }`.
   The hub answers `{ "hub.url", "hub.topic", access_token, expires_in, protocolVersion, user, app }`.
4. The hub answers 401 to a `pairingId` that it does not know for this origin, in either request, and to a `clientProof` that does not verify.

A pairing belongs to the origin that made it.
To any other origin its `pairingId` is unknown.
The same holds for what a session gives: an `access_token` and a socket address work only from the origin that obtained them, and the hub answers 401 and 404 to any other.

A `hubNonce` works once, and for 60 seconds.
The hub answers 401 to one it did not issue, has already confirmed, or issued more than 60 seconds ago.
A confirm that fails spends the nonce too.

The subscriber then uses `access_token` as the bearer token on subscribe, publish and get-context.
The hub creates the topic, one per Roy session.

Requests and answers on these endpoints are JSON, with `Content-Type: application/json`.
`user` is `{ name, email }` in both directions.
`app` is `{ name, version }` and describes Roy, as `client` in the pair request describes the subscriber.
`protocolVersion` is the version the hub chose from the `protocolVersions` of the pair request.
A hub that supports several versions keeps the chosen one with the pairing.
This document is version 0.

```json
{
  "hub.url": "http://127.0.0.1:44769/hub",
  "hub.topic": "7f2a1c0e-55b1-4a0c-8f37-2f0d9a6f4b21",
  "access_token": "Zm9yLWV4YW1wbGUtb25seQ",
  "expires_in": 3600,
  "protocolVersion": 0,
  "user": { "name": "Robin Example", "email": "robin@example.org" },
  "app": { "name": "Roy Desktop", "version": "1.0.0" }
}
```

### When the hub answers 401

1. After a 401 to the confirm request, the client runs the exchange once more from step 1, since the nonce is spent.
2. A 401 to `POST /session`, or to the second confirm, means that the hub does not know the pairing.
   The client keeps the stored key and does not pair.
   It tells the page that a pairing is needed because Roy no longer recognizes this browser.
3. Only a request from the user after that, such as a click on a button in the page, makes the client pair again.
   The client replaces the stored key once the new pairing has succeeded, and a pairing that is denied or times out leaves it in place.
4. A session that succeeds under the stored pairing shows that the hub knows it after all.
   A 401 that comes later is then handled from rule 2 again: the page is told first, and only a request after that pairs.

The same holds on page load, on a reconnect and when a token is renewed.
The client never pairs on its own, since a pairing raises a prompt in Roy, and since a 401 does not show who answered.

The pairing that follows the user's request trusts whatever is listening on the port at that moment.
Nothing in the exchange shows that it is Roy: if another program answers, the page pairs with that program and sends it the open report.
The notice to the user is the only defence on this path, so a page must show it in words that say what changed and what to check: Roy did not recognize this browser, and the user should connect again only if Roy itself then asks to approve the website.

### Proofs

Each nonce is 32 random bytes as base64url without padding, which is 43 characters.
The hub answers 400 to a `clientNonce` of any other shape, so that no nonce can hold the `\n` that separates the parts of a proof.
A proof is an HMAC-SHA-256 under the pairing secret, as base64url without padding.
Its input is the UTF-8 bytes of four parts joined by a single `\n`.

```
hubProof    = HMAC-SHA-256(secret, "hub\n" + clientNonce + "\n" + hubNonce + "\n" + origin)
clientProof = HMAC-SHA-256(secret, "client\n" + clientNonce + "\n" + hubNonce + "\n" + origin)
```

The nonces go in as the base64url strings that were sent, not as decoded bytes.
`origin` is the serialized origin exactly as the browser sends it in the `Origin` header, such as `https://pacs.example.org`.
The hub compares proofs in constant time.

### What the proofs show

`hubProof` shows that whatever answered holds the pairing secret, and `clientProof` shows the same of the page.
So a session under a stored pairing reaches the Roy that the user paired with, and not something else that listens on the port.

The proofs show nothing about a pairing itself.
`POST /pair` is answered by whatever listens on the port at that moment, so a first pairing, and every new one, trusts the listener.
A 401 can come from anything too.
A program on the same machine that listens on the port while Roy is not running can answer 401 to a session and then answer a pair request itself, with no prompt in Roy.
This protocol does not defend against that program, as [hub address](#hub-address) says.
What [the rules for a 401](#when-the-hub-answers-401) do is make that path need the user: a page that is paired never pairs again unless its user asks, after being told that Roy no longer recognizes the browser.
A user who is asked to pair again and sees no prompt in Roy should not go on.

### Who is signed in

Each side sends `user` with what a person would recognize, a name and an email address at least, and no internal identifiers.
Each side shows the other's.
A mismatch does not block anything in this version.

`client`, `user` and every other string a page sends are chosen by the page.
Roy shows them as plain text, with control characters removed and long values cut, so that a name cannot pass for a line of Roy's own.

## FHIRcast subset

| Primitive                 | Use                                            |
| ------------------------- | ---------------------------------------------- |
| Configuration             | The subscriber learns what the hub supports.   |
| Subscribe                 | Once per session.                              |
| Event delivery and answer | Every delivery is answered.                    |
| Publish                   | The subscriber publishes open and close.       |
| `DiagnosticReport-open`   | The subscriber announces the case.             |
| `DiagnosticReport-update` | Roy publishes report text and status.          |
| `DiagnosticReport-close`  | The case left the screen, or a sign completed. |
| `syncerror`               | The subscriber could not act on an event.      |
| Content versions          | Order the updates, and show a missed one.      |
| Get current context       | Recovery after a reconnect or a version gap.   |

### Endpoints

`hub.url` is `http://127.0.0.1:44769/hub`.
As in FHIRcast, subscribe and publish both go to `hub.url`, and the hub tells them apart by `Content-Type`.

| Request                                                                 | Primitive           |
| ----------------------------------------------------------------------- | ------------------- |
| `GET {hub.url}/.well-known/fhircast-configuration`                      | Configuration       |
| `POST {hub.url}` with `Content-Type: application/x-www-form-urlencoded` | Subscribe           |
| `POST {hub.url}` with `Content-Type: application/json`                  | Publish             |
| `GET {hub.url}/{hub.topic}`                                             | Get current context |

Configuration needs no token, so the client can read it before a session.
The other three carry `Authorization: Bearer {access_token}`, and the hub answers 401 without a valid token.
The hub answers 400 to a request it cannot read, or one that names a topic other than the token's.

### Configuration

```json
{
  "eventsSupported": [
    "DiagnosticReport-open",
    "DiagnosticReport-update",
    "DiagnosticReport-close",
    "syncerror"
  ],
  "websocketSupport": true,
  "fhircastVersion": "3.0.0",
  "fhirVersion": "R4",
  "getCurrentSupport": true,
  "capabilities": { "supportsGetCurrentContext": true }
}
```

### Subscribe

The subscriber sends a form-encoded `POST` to `hub.url` with `hub.channel.type=websocket`, `hub.mode=subscribe`, `hub.topic` and `hub.events`.
`hub.events` is the event names joined by commas.
One more field, `roy.takeover`, is this link's own, and [one subscription](#one-subscription) says what it does.
The hub answers 202 with a JSON body holding `hub.channel.endpoint`, an unguessable WebSocket address under `ws://127.0.0.1:44769/`.

```json
{ "hub.channel.endpoint": "ws://127.0.0.1:44769/hub/ws/3f0c1f7e-8a8b-4f0e-9c56-6f1d2b7a9e44" }
```

The subscriber opens that address as given.
The address is the credential, so the socket carries no token.
An address accepts one socket, within 5 seconds of the answer that gave it.
The time is short because an unused address holds the topic, and a subscriber opens its socket at once.
The hub answers 404 to an upgrade on an address it did not give, that was already used, or that is older than that.
The hub confirms the subscription with the first frame on the socket, then resends the current open event if there is one.
The resent event is the open as first broadcast, with the same `id` and the `context.versionId` of the open, which later updates may have replaced.
A subscriber that already holds a version for that open keeps it, and takes the current one from [get current context](#get-current-context).
The hub sends a subscriber only the events named in its `hub.events`.

```json
{
  "hub.mode": "subscribe",
  "hub.topic": "7f2a1c0e-55b1-4a0c-8f37-2f0d9a6f4b21",
  "hub.events": "DiagnosticReport-open,DiagnosticReport-update,DiagnosticReport-close,syncerror",
  "hub.lease_seconds": 86400
}
```

FHIRcast requires `hub.lease_seconds`, but the subscription lasts as long as the socket, and the client does not renew it.
When the hub ends a subscription, it sends a frame with `"hub.mode": "denied"`, the same `hub.topic` and `hub.events`, and an optional `hub.reason`, then closes the socket.
It does so when the Roy session ends, when Roy forgets the pairing that the subscription was made under, and when another subscription replaces this one.
Forgetting a pairing also ends its tokens and its unused socket addresses, so a website that is no longer paired receives nothing more.

### One subscription

A topic has one subscription at a time, whichever window or website it comes from.
A subscription begins with the hub's 202.
It ends when its socket ends, when the hub ends it, or when its address was not opened within the 5 seconds.

While a subscription exists, the hub answers 409 to another subscribe request, with a JSON body.

```json
{ "roy.reason": "taken", "hub.reason": "The topic already has a subscription." }
```

`roy.reason` is for the client, and `hub.reason` is a line for a developer.
The hub answers 400 to a subscribe request that it cannot read, whether or not a subscription exists.

A subscribe request that carries the field `roy.takeover` with the value `true` replaces whatever subscription exists, where the hub would otherwise answer 409.
This is a takeover.
It is the page's choice, and the client never asks for one on its own.
Nothing else replaces a subscription: the hub does not tell one window from another, so a request from the page that held the subscription before is refused like any other while that subscription exists.

The subscription in the way may therefore be the client's own.
A page that reloads, and a client that has just lost its socket, can ask before the hub has seen the earlier socket end.
So a client that is refused waits for a short pause and sends the subscribe request once more.
The client pauses for 500 milliseconds, which a subscriber can change.
On loopback a hub learns of a closed socket within milliseconds, so the pause leaves it ample time, and a second window is still told without a wait that its user would notice.
If the second request is refused too, the client tells the page that Roy is linked in another window, and does not try again on its own.
A takeover is never refused in this way, and needs no second request.

The hub holds the topic from its 202, and not from the socket, so that the answer to a subscribe request does not depend on how far an earlier one has come.
That is why an address lasts only 5 seconds.
A page that reloads between the 202 and its socket leaves a subscription that nobody will open, and is refused until that time is up.

To replace a subscription, the hub ends it before it answers the request.
It sends the `denied` frame with `"roy.reason": "replaced"` beside the other fields, and closes the socket.
A subscription whose socket was not open yet loses its address.

```json
{
  "hub.mode": "denied",
  "hub.topic": "7f2a1c0e-55b1-4a0c-8f37-2f0d9a6f4b21",
  "hub.events": "DiagnosticReport-open,DiagnosticReport-update,DiagnosticReport-close,syncerror",
  "hub.reason": "Another subscription replaced this one.",
  "roy.reason": "replaced"
}
```

The client of a replaced subscription stops, tells the page, and no longer has its report open.
It does not connect again on its own, since two windows would then take the link from each other without end.
Only its page can take the link back, with a takeover.

Replacing the subscription changes nothing else at the hub.
The open report stays open with its content, and the new subscription is sent the open event, like any new subscription.
For an update that the earlier subscription had not answered, being replaced is the same as losing its socket.
The update is left to the 10 seconds, after which a status change is not confirmed and can only be retried, as [no answer in time](#no-answer-in-time) says.
A status change that was unresolved stays unresolved.
A retry reaches the new subscription.

### Event delivery and answer

The hub sends each event on the socket as `{ timestamp, id, event }`.
The subscriber answers on the socket with `{ id, status }`.

| Status    | Meaning                        |
| --------- | ------------------------------ |
| 200       | Acted on.                      |
| 202       | Received only.                 |
| 409       | Refused.                       |
| Other 4xx | Not understood, such as a 400. |
| 5xx       | Failed.                        |

Send `status` as a number, and accept a number or a string.
Any 2xx is success and anything else is a failure.

An answer with a failure status may carry `message`, a short reason for a person.
`message` is an addition to FHIRcast.

Roy shows `message` to its user, so it must be written for that user and carry no more patient data than the user needs to act on it.
A subscriber sends only a reason that its own code chose for this purpose.
An error it did not expect, such as one from its backend, may hold patient data, so the subscriber answers 500 with a fixed text in its place.
The client does this: it forwards the message of its `Refusal` and `Failure` errors, and answers any other error from the page with 500 and `"The subscriber failed."`.
The hub cuts a `message` longer than 500 characters.

```json
{
  "id": "5b0f6f0a-91c5-4a55-8a0e-0c6f3f1e2d77",
  "status": 500,
  "message": "The report could not be stored."
}
```

The subscriber should answer within 10 seconds.
After 10 seconds the hub treats the event as unanswered, and tells Roy.
It keeps the subscription and does not send the event again on its own.
An answer that arrives later still counts for a status change, as [confirming a status change](#confirming-a-status-change) says.
A late answer to a draft changes nothing, since Roy has moved on to a newer draft by then.
The hub ignores an answer whose `id` it does not know.

### Publish

The subscriber sends a JSON `POST` to `hub.url` with the same `{ timestamp, id, event }` envelope.
The publisher makes the `id`, which must be unique, and the hub broadcasts the event under the same `id`.
The hub answers 202 when it accepts the event, then broadcasts it to the topic's subscription, which is usually the sender's own.
A publisher treats any 2xx as accepted.
Publishing needs a token and no subscription, so a window that was replaced can still publish until its token ends.
A subscriber answers the broadcast of its own event with 200, and an open or a close that it did not publish with 202.
Such an event is the open that the hub resends to a new subscription, or comes from a window that held the subscription before.
The hub answers 403 to a `DiagnosticReport-update` from a subscriber, whatever it holds, since in this version only Roy publishes updates.
It broadcasts nothing for an event it rejects.
The hub answers 202 to an event whose name it does not know, and does not broadcast it.

The hub reads this much of an event before it accepts it.

| Event                     | What the context must hold                                                              |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `DiagnosticReport-open`   | `report`, `patient` and at least one `study`, each a resource of its type with an `id`. |
| `DiagnosticReport-close`  | The same as an open.                                                                    |
| `DiagnosticReport-update` | `report` and `patient` as references, and `updates` with an entry for that report.      |
| `syncerror`               | `operationoutcome` with a resource.                                                     |

It does not check the [required fields](#required-fields) of each resource.
They are a duty of the publisher, and a receiver may rely on them.

The hub's answers to a request have an order, and the first that applies is given.

| Status | When                                                                                      |
| ------ | ----------------------------------------------------------------------------------------- |
| 403    | The `Origin` or the `Host` is not allowed.                                                |
| 413    | The body is larger than 1 MiB.                                                            |
| 401    | The token is missing, unknown, expired, or was given to another origin.                   |
| 400    | The body is not an event, names another `hub.topic`, or lacks what the table above lists. |
| 403    | The event is an update from a subscriber.                                                 |
| 409    | A close names a report other than the open one, or no report is open.                     |

So a 400 comes before a 409: an event that the hub cannot read is answered 400 whatever is open.
An update from a subscriber is answered 403 before its context is read.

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

The resources are abbreviated here.
[Report content](#report-content) gives their required fields.

The report's `status` is the status the subscriber has stored, or `registered` when nothing is written yet.
Its `presentedForm` holds the existing report text, if there is any.

One report is open per topic in this version.
An open replaces whatever was open before, and the hub assigns it a new `context.versionId`.
If it names a different report, the hub drops the shared content of the earlier one, and no close is implied or sent.
If it names the report that is already open, the hub keeps the shared content, and a status change of that report stays as it was, pending or not.

A subscriber that has a report open lets go of it when an open that it did not publish names a different report.
Such an open may have been on its way from a window that held the subscription before.
From then on the subscriber does not have the report open: it answers 202 to updates, and publishes no close for it.

### DiagnosticReport-update

Published by Roy to send report text or a status.
A subscriber does not publish updates.
Every update carries the report's `status`, and its text except on a discard.
A `partial` update is a draft and leaves the case open.
The other statuses are status changes, covered in [confirming a status change](#confirming-a-status-change).

The context holds `report` and `patient` as references, and `updates`, a transaction `Bundle`.
Bundle entries use `PUT` with `request.url`.

```json
{
  "timestamp": "2026-01-15T14:05:40.000Z",
  "id": "5b0f6f0a-91c5-4a55-8a0e-0c6f3f1e2d77",
  "event": {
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
}
```

The resource is abbreviated here.
The report to act on is the Bundle entry whose resource is a `DiagnosticReport` with the `id` that the `report` reference names.

The subscriber must accept a draft at any time while the report is open, until it has performed a status change for it.
It answers 200 to a draft once the text is stored, or 202 if it only received it.
How often Roy sends one is Roy's choice and not part of this protocol.

The subscriber handles updates one at a time, in the order they arrive.
It answers 400 to an update it cannot read.
It answers 202 to an update for a report that it does not have open.
A report whose close it is about to publish, or has published, counts as not open, even before the hub has the close.
A 409 or a 5xx would say that it tried and could not, and it has not tried.

### DiagnosticReport-close

Published by the subscriber when the case leaves the screen or a status change completes.
It has the same context keys as open, each a full resource with the [required fields](#required-fields).
The report's `id` is that of the open report, and its `status` is the status the subscriber has stored.
It needs no `presentedForm`.
A close that completes a status change names the status event, as [confirming a status change](#confirming-a-status-change) describes.

A subscriber whose case leaves the screen while it performs a status change holds its close back until the change has ended.
It then publishes the close that fits: one that names the status event when the change succeeded, and a plain one otherwise.
A plain close sent while the change is being performed would tell Roy that the case closed without it, and a change that then succeeds would be lost to Roy.
The client does this, so a status handler that never settles holds the close for as long as the page lives.

After the broadcast the hub drops the context and the shared content, and get current context returns the empty answer.

A subscriber lets go of its report in the same way when a close that it did not publish names it.

A close from the subscriber wins over edits that Roy has not published yet.
Roy cannot publish an update for the closed report, as for any report that is not open.
Roy does not open the report again, and what it does with the unsent text is its own choice.

### Content versions

The hub assigns a `context.versionId` at open and on every update.
It adds the version to the `event` object of the open event it broadcasts.
A version is an opaque string, unique within the topic.

The hub broadcasts each update with a new `context.versionId` and the earlier one as `context.priorVersionId`, as in the example under [DiagnosticReport-update](#diagnosticreport-update).
A subscriber holds the version of the latest event it received for its report.
A `context.priorVersionId` other than the version it holds shows that it missed an event, and it calls [get current context](#get-current-context).

A subscriber sends no version in the open and close events it publishes.
The rule that a publisher names the version it holds applies to updates, which only Roy publishes, inside the hub's process.

### Get current context

`GET {hub.url}/{hub.topic}` returns the open context and a `content` Bundle.

```json
{
  "context.type": "DiagnosticReport",
  "context.versionId": "b9574cb0-e9e4-4be3-9957-3bcb4a6e1a2c",
  "context": [
    { "key": "report", "resource": { "resourceType": "DiagnosticReport", "id": "report-1" } },
    { "key": "patient", "resource": { "resourceType": "Patient", "id": "patient-1" } },
    { "key": "study", "resource": { "resourceType": "ImagingStudy", "id": "study-1" } },
    {
      "key": "content",
      "resource": {
        "resourceType": "Bundle",
        "type": "collection",
        "entry": [{ "resource": { "resourceType": "DiagnosticReport", "id": "report-1" } }]
      }
    }
  ]
}
```

`report`, `patient` and `study` are the resources from the open event, unchanged.
The `content` Bundle holds the report as of the latest update, with its status and text, and its entries have no `request`.
Until the first update it has no entries, and `entry` is left out, since FHIR does not allow an empty array.

With no report open, the hub answers 200 with an empty context and no `context.versionId`.

```json
{ "context.type": "", "context": [] }
```

A subscriber that has a report open calls it after a reconnect, and when a `context.priorVersionId` does not match the version it holds.
It takes `context.versionId` from the answer as the version it holds.
It does not act on the `content` Bundle, since Roy publishes again whatever still needs an answer.
An update that led to the call is then handled as usual, because every update carries the full status and text.

If the answer names another report, or none, the subscriber's report is no longer open.
The subscriber does not publish its open again on its own, since whoever changed the context did so later.

### syncerror

Carries one `OperationOutcome` under the key `operationoutcome`.

```json
{
  "timestamp": "2026-01-15T14:05:52.000Z",
  "id": "c1d7a3f2-64a9-4a8e-b0a1-7d2f5e9c3b18",
  "event": {
    "hub.topic": "7f2a1c0e-55b1-4a0c-8f37-2f0d9a6f4b21",
    "hub.event": "syncerror",
    "context": [
      {
        "key": "operationoutcome",
        "resource": {
          "resourceType": "OperationOutcome",
          "issue": [
            {
              "severity": "warning",
              "code": "processing",
              "diagnostics": "The report could not be stored.",
              "details": {
                "coding": [
                  {
                    "system": "https://fhircast.hl7.org/events/syncerror/eventid",
                    "code": "5b0f6f0a-91c5-4a55-8a0e-0c6f3f1e2d77"
                  },
                  {
                    "system": "https://fhircast.hl7.org/events/syncerror/eventname",
                    "code": "DiagnosticReport-update"
                  },
                  {
                    "system": "https://fhircast.hl7.org/events/syncerror/subscriber",
                    "code": "Example Worklist"
                  }
                ]
              }
            }
          ]
        }
      }
    ]
  }
}
```

The codings name the event the error is about and the subscriber that failed, by the `client.name` it gave when pairing.
A coding is left out when there is nothing to name.
`diagnostics` is a short reason for a person and holds no patient data.

A subscriber may publish one, for an event it answered 202 and then could not act on.
The hub sends none of its own.
In FHIRcast a hub tells the other subscribers when one fails or goes away, and a topic here has no other subscriber.
Roy shares the hub's process and sees each answer, or the lack of one, directly.

For Roy, a `syncerror` that names a status event of the open report fails that status change, whoever sent it.
One that names no event fails the status change that is pending or was not confirmed in time, though it does not [resolve](#no-answer-in-time) it.
One that names another event, such as a draft, changes nothing for Roy.
A subscriber answers a `syncerror` with 200.

## Report content

Resources are FHIR R4.
The session answer carries a protocol version, so this can change later.

FHIRcast's own examples name the report's study list `study` in one place and `imagingStudy` in another.
This link uses the R4 name, `imagingStudy`.

### Required fields

| Resource           | Required                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `DiagnosticReport` | `id`, `status`, `code`, `subject`, at least one `identifier`, and `imagingStudy` references |
| `ImagingStudy`     | `id`, at least one `identifier`, `status`, `subject`                                        |
| `Patient`          | `id`, at least one `identifier`. Name, sex and birth date when known                        |

`DiagnosticReport.code` is LOINC 19005-8.
A report inside an update always carries `id`, `status`, `code`, `subject` and the changed fields, so it is valid whether or not a receiver expects a full resource.

### Case facts

The client takes named arguments for the known facts and writes each to its standard place.

| Fact                          | Place                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------- |
| Patient id                    | `Patient.identifier`, typed `MR` from `http://terminology.hl7.org/CodeSystem/v2-0203` |
| Patient name, birth date, sex | `Patient.name[].text`, `Patient.birthDate`, `Patient.gender`                          |
| Accession                     | `ImagingStudy.identifier`, typed `ACSN` from the same system                          |
| Study instance UID            | `ImagingStudy.identifier`, system `urn:dicom:uid`, value `urn:oid:<uid>`              |
| Modality                      | `ImagingStudy.modality`, each a `Coding` from the DICOM system below                  |
| Study description             | `ImagingStudy.description`                                                            |
| Procedure                     | `ImagingStudy.procedureCode[].text`                                                   |
| Reason for exam               | `ImagingStudy.reasonCode[].text`                                                      |
| Order comments                | `ImagingStudy.note[].text`                                                            |
| Study date                    | `ImagingStudy.started`                                                                |
| Report id                     | `DiagnosticReport.id` and `DiagnosticReport.identifier`                               |

The `system` of a modality is `http://dicom.nema.org/resources/ontology/DCM`, and its `code` is the DICOM modality, such as `CT`.
The report id must be a valid FHIR `id`: 1 to 64 letters, digits, hyphens and dots.
The `id` of the `Patient` and of each `ImagingStudy` is local to the report's context, and the client makes them up, as `patient-1`, `study-1`, `study-2` and so on.
References use the relative form, such as `Patient/patient-1`.
`ImagingStudy.status` is `available`.

Any other fact goes as a label and value pair.
Each pair is one extension on the `DiagnosticReport`, with the URL `https://radoverlay.com/fhir/StructureDefinition/case-fact`.
It holds two nested extensions, `label` and `value`, each a `valueString`.

```json
{
  "url": "https://radoverlay.com/fhir/StructureDefinition/case-fact",
  "extension": [
    { "url": "label", "valueString": "Referring physician" },
    { "url": "value", "valueString": "Dr. Example" }
  ]
}
```

Receivers ignore extensions they do not know, as FHIR requires.

### Report text

The text is in `DiagnosticReport.presentedForm`, as one `Attachment` with `contentType: "text/plain; charset=utf-8"` and the text as base64 in `data`.
It is plain text, with lines separated by `\n`.
Every message names the content type, so another format can be added later without a breaking change.

### Report status

| Action               | `DiagnosticReport.status`                    |
| -------------------- | -------------------------------------------- |
| Save without signing | `partial`                                    |
| Preliminary sign     | `preliminary`                                |
| Sign                 | `final`                                      |
| Sign an addendum     | `amended`. Receivers also accept `appended`. |
| Discard              | `cancelled`                                  |

In FHIR's value set, `appended` and `corrected` sit under `amended`.
`corrected` is left free for a future true correction.
The client exposes these actions by name, so a wire value can change without subscriber code changing.

## Confirming a status change

The same rules cover sign, preliminary sign, addendum and discard.
A topic has one subscriber, so its answer is the answer.

### The normal path

1. Roy publishes an update with the new status and the full report text.
2. The subscriber answers 200 only after the report is stored and queued for delivery.
   This is the confirmation, and Roy shows the report as signed.
3. The subscriber then publishes `DiagnosticReport-close`.
   Its report carries the stored status, and one extension that names the status event the close completes.

```json
{
  "url": "https://radoverlay.com/fhir/StructureDefinition/status-event",
  "valueString": "5b0f6f0a-91c5-4a55-8a0e-0c6f3f1e2d77"
}
```

The `valueString` is the `id` of the status event.
A close for any other reason, as when the case leaves the screen, carries no such extension.

Roy publishes no update while a status change is pending, neither a second status change nor a draft.

### How a status change ends

| It ends            | When Roy receives                                        | What Roy shows                                  | What Roy may publish for that report                  |
| ------------------ | -------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------- |
| Confirmed          | A 200 to the status event, or a close that names it      | Signed.                                         | Nothing more, until the report is closed.             |
| Failed for certain | An error status, or a `syncerror` that names the event   | Sign failed, with the reason. The case stays.   | Drafts, a [retry](#retry), a change under a new `id`. |
| Failed for certain | A 202, or no subscriber, on the first publication        | Sign failed: no subscriber has the report open. | The same.                                             |
| Not confirmed      | None of these within 10 seconds                          | Sign not confirmed. Roy offers a retry.         | Only a retry of that status event.                    |
| Closed without it  | Any other close, or an open of another report, meanwhile | Sign not confirmed, and the case is closed.     | Nothing, and there is no retry.                       |

The sections below take these one at a time.

### The 200 is lost

A close that names the status event confirms the change with no 200 seen: the answer was lost, and the close proves it.
It confirms even after the change failed or was not confirmed in time.
A 200 that arrives after the 10 seconds, or after a failure, still confirms.

A close proves a status change only when it names that status event.
The status in the close proves nothing, since the report may have had that status before, as on a second preliminary or an addendum to an amended report.

### The subscriber fails or refuses

The subscriber answers an error status if the change fails, and it never answers 202 to a status change of a report that it has open.
An error status says that the change was not performed, and so does a `syncerror` that names the status event.
Roy shows the reason, and the case stays open.
A `syncerror` that names no event fails a pending status change in the same way.

### Nobody has the report open

A 202 says that the subscriber does not have the report open, so nobody acts on the update.
Roy never takes a 202 as the confirmation of a status change, and it does not wait for the 10 seconds.

- A status change fails at once, with the reason that no subscriber has the report open.
- A draft counts as received, which tells Roy that it arrived and not that it is stored.
- An update that the hub could send to no subscription fails at once in the same way.

On its first publication the status event has then reached nobody who could have performed it, so it has failed for certain.

### No answer in time

A subscriber that loses its socket before it answers leaves the update to the 10 seconds, and so does one whose subscription is [replaced](#one-subscription).

A status change that got no answer in time is unresolved: the subscriber may have performed it, or may yet.
Until it is resolved Roy publishes nothing else for that report, neither a draft nor a status change under a new `id`.
A draft could land on a report that is signed by then, and a second `id` could make a second final report, which no check for a repeated `id` can catch.
Roy may only [retry](#retry) the identical event.

An unresolved status change is resolved by what confirms it, a 200 or a close that names it, or by what fails it for certain, an error status or a `syncerror` that names it.

Nothing else resolves it.
A retry that ends because no subscriber has the report open has reached nobody who could tell, as while the page reloads or after another window took the link over.
A `syncerror` that names no event does not say which event it is about.
Roy shows both as a failure, and can still only retry.
So the way out of an unresolved status change is a retry that gets an answer, or the subscriber closing the report.

### The case closes without the change

A close that names no event, or another one, says that the case closed without the change, whatever status it carries.
So does an open of another report.
Roy shows the status change as not confirmed and the case as closed, and there is no retry.

### An earlier status event is performed after all

All of this holds for every status event of the open report, not only the latest.
After a status change has failed, Roy may publish another under a new `id`, while the subscriber performs the first after all.
A 200 to the earlier event, or a close that names it, then confirms the earlier event.
Roy takes the report as changed by that event, and publishes nothing more for it.

### After the confirmation

After a subscriber has answered 200 to a status change, it answers 409 to every later update for that report, until the report is closed.
An update that was already on its way must not be performed on a report whose status has changed.
Otherwise a draft could be stored as `partial` over a signed report, or a second sign under another `id` could make a second final report.
The subscriber never passes such an update to its backend.

Roy holds to the same rule from its side.
Once a status change is confirmed, Roy publishes nothing more for that report, whether or not the close has arrived.
A subscriber's memory of the change may be gone by then: a page that reloads between its 200 and its close takes the report back as open, and would store a draft over the signed report.
An open of the same report does not lift the rule.
Only a close does, after which a new open starts afresh, as for an addendum.

### Retry

Roy may retry a status change that failed or was not confirmed in time, while its report is open.

An unresolved status change can be retried for as long as it is unresolved, since Roy publishes nothing else that could come between.
Only a repeated `id` lets the subscriber find a duplicate.

A status change that failed for certain can be retried until Roy publishes a draft for the report.
After a draft the same event again would bring back the text of before, so Roy then publishes a new status change, with a new `id`.

An open is not an update.
A subscriber that publishes its open again for the report that is already open, as a page does after a reload, does not end the retry.

A retry reuses the same event `id`.
It is the same event again, with the same `context.versionId` and `context.priorVersionId`, so the subscriber checks for a repeated `id` before it compares versions.
The subscriber's backend must treat a repeated `id` as a duplicate, so that a retried sign cannot create two final reports.

The client helps with this for as long as the page lives.
It answers 200 again to a repeated `id` that it has answered 200 before, without performing the change again, and makes sure that the close is published.
It performs the change again for a repeated `id` that failed.
A repeated `id` that arrives while the first is still being handled waits for it.

A page that was reloaded has lost that memory.
A status event that Roy retries after the reload reaches the page's handler again, under the same `id`, also when the page before the reload had performed it.
Only the backend's check for a repeated `id` makes that safe.

## Token expiry and reconnect

### Token expiry

`expires_in` is the lifetime of `access_token` in seconds.
The token is needed on HTTP requests only, and an open socket outlives it.
When the hub answers 401 to a request that carries the token, the client starts a new session, without a new pairing, and retries the request once.

### Lost socket

1. The client starts a new session, waiting longer after each failed attempt.
2. It subscribes again.
3. The hub confirms the subscription and resends the current open event, if there is one.
4. When the client has a report open, it calls [get current context](#get-current-context).

In step 2 the hub may answer 409: it has not seen the lost socket end yet, or another window took the link while this one was away.
The client asks once more after its pause, and stops trying if it is refused again, as [one subscription](#one-subscription) says.

A new session returns the same `hub.topic` for as long as the Roy session lasts.
A different `hub.topic` means Roy restarted and the hub holds no context.
Tokens from before the restart no longer work.
If the subscriber still has a report open, the client then publishes its `DiagnosticReport-open` again.
The open published again carries the status and the text that the subscriber has stored by then.

In step 1 the hub may answer 401 because it no longer knows the pairing.
The client then waits for its user, as in [when the hub answers 401](#when-the-hub-answers-401).

An event the subscriber was handling when the socket dropped is unanswered.
The client does not answer it on the new socket.
For a status change, the rules in [confirming a status change](#confirming-a-status-change) apply, and Roy retries with the same `id`.
If the change succeeds after the socket dropped, the client still publishes the close.
When it publishes depends on what the client knows by then, and a hub must take both.

- A client that knows of the drop publishes nothing until it is subscribed again.
  The hub has resent the open event by then, and the close follows it.
- A client that has not noticed the drop yet sends its 200 on a socket that is gone, and publishes the close at once, with the token it holds.
  The hub then has no subscription to broadcast the close to, and resends no open event to the next one.

A subscriber cannot choose between the two, since a connection that is cut without a word is noticed late.
Either way the close names the status event, and so confirms the change.
If Roy restarted meanwhile, the hub answers 401 to a close under the old token.
The client then finds the new topic, and does not publish that close again, since the new topic never held the report.

### Reload

A page that reloads loses its socket and its state, while the hub still holds the report it opened.
The page cannot say in time that it is going away, so it publishes no close.

A reload is not a takeover.
The page subscribes like any other, and the topic is free once the hub has seen the socket from before the reload end.
A page that is back sooner is refused once, and gets through with its second request, as [one subscription](#one-subscription) says.

The client also keeps the `id` of its latest accepted open event in the tab's `sessionStorage`, and removes it when the report is no longer open.
The stored value is an event `id` and nothing else.
When the hub resends an open event after the reload, and its `id` is the stored one, the client has that report open again.
It takes the case from the resent event and the version from [get current context](#get-current-context), and answers the event with 200.

The client takes back only the open event that this tab published.
An open under any other `id` belongs to another window, and is answered with 202.
So a window that takes the link over does not take the report of the window before it.
It opens its own case, which replaces that report.

The tab is not the page.
`sessionStorage` belongs to the tab and the origin, so the page that takes the report back may be another one than the page that opened it, as after a navigation within the tab.
That page may show another case, or none.
So the client tells the page which report it has taken back, and the page compares it with what is on screen.
The client never closes a report at the hub on its own after a reload.
The page closes the report, or opens another, when it knows what is on screen.
Until it does, updates for the report that was taken back reach the page, each naming that report.

The resent open carries the status and the text of the first broadcast.
A page that stored drafts or a status since then opens the report again with what it has stored.

One limit is known.
A copy of a tab's `sessionStorage` holds the `id` of the open event.
"Duplicate tab" makes such a copy, and so may a window that the page opens.
The copy is refused like any second window, and a client that was refused takes no report back, also when its page then takes the link over.
A copy that takes over as it loads was never refused.
It takes the original's report back, as a page does after a reload, and tells its page.

## Several studies on one report

A report may cover several accessions.
The open event carries one `study` entry for each, and the report's `imagingStudy` lists them all.

Adding or removing an accession while the report is open is not in this version.

## Tolerance

Both sides ignore frames, event names and fields they do not know.
A subscriber still answers an event whose name it does not know, with 202.
Event names compare without regard to case, as in FHIRcast.

## Deviations from FHIRcast

| Item                                           | What this link does                                                                                   |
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

## Not in this version

| Item                                                                        | Note                                                                 |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `DocumentReference` content, such as worksheets                             | Would ride in the open event or an update. Needs a size rule.        |
| `Observation` and `ImagingSelection` content, and `DiagnosticReport-select` | Depends on a viewer exposing measurements.                           |
| Roy opening a report                                                        | The subscriber always opens.                                         |
| Accessions added or removed while a report is open                          | See [several studies on one report](#several-studies-on-one-report). |
| Several reports open at once                                                | One open report per topic.                                           |
| Several subscribers on a topic, as for a worklist beside a PACS             | Deferred. The rules for combining their answers are not defined.     |
| `UserLogout`, `UserHibernate`, `Home-open`                                  | No need yet.                                                         |

## References

- [FHIRcast 3.0.0](https://fhircast.hl7.org/)
  - [Subscribing](https://fhircast.hl7.org/2-4-Subscribing.html)
  - [Receiving events and answers](https://fhircast.hl7.org/2-5-ReceiveEventNotification.html)
  - [Publishing](https://fhircast.hl7.org/2-6-SendEventNotification.html)
  - [Get current context](https://fhircast.hl7.org/2-9-GetCurrentContext.html)
  - [Content sharing](https://fhircast.hl7.org/2-10-ContentSharing.html)
  - [DiagnosticReport-open](https://fhircast.hl7.org/3-6-1-DiagnosticReport-open.html)
  - [DiagnosticReport-update](https://fhircast.hl7.org/3-6-3-DiagnosticReport-update.html)
  - [SyncError](https://fhircast.hl7.org/3-2-1-SyncError.html)
- FHIR R4
  - [DiagnosticReport](https://hl7.org/fhir/R4/diagnosticreport.html)
  - [ImagingStudy](https://hl7.org/fhir/R4/imagingstudy.html)
  - [Patient](https://hl7.org/fhir/R4/patient.html)
  - [Bundle](https://hl7.org/fhir/R4/bundle.html)
- [IHE Integrated Reporting Applications](https://profiles.ihe.net/RAD/IRA/), trial implementation
- [Web Crypto](https://w3c.github.io/webcrypto/)
