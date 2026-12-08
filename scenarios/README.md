# Scenarios

A scenario is one expected exchange between a subscriber, the hub and Roy, written as a JSON file.
Together the files are the contract of [the protocol](../spec/protocol.md): what the specification says in prose, they say as messages.
Like the rest of this repository they are a draft.

One file serves three consumers.

| Consumer | What is under test       | Who plays the subscriber               | Who plays the hub and Roy |
| -------- | ------------------------ | -------------------------------------- | ------------------------- |
| `hub`    | A hub                    | The runner, on the raw wire            | The hub under test        |
| `client` | The client in this repo  | The client, driven by the runner       | The stand-in hub          |
| `page`   | A developer's subscriber | The page, driven by a person or a test | The stand-in hub          |

A hub written in another language should pass the same files with a runner of its own.
It should take the files from this repository at a pinned commit, and move the pin on purpose.
This page is meant to be enough to write that runner.

## Files

| File                   | Holds                                                                |
| ---------------------- | -------------------------------------------------------------------- |
| `NN-name.json`         | One scenario. The number groups related scenarios.                   |
| `fixtures.json`        | The synthetic cases and report texts that the scenarios cite.        |
| `scenario.schema.json` | A JSON Schema for a scenario file, after its fixtures are filled in. |

All case data is synthetic and looks it.

## A scenario file

```json
{
  "title": "Roy sends a draft, and the subscriber stores it",
  "consumers": ["hub", "client", "page"],
  "given": ["03-open-one-study"],
  "steps": []
}
```

- `title` says what the scenario shows.
- `consumers` lists who the scenario applies to when it runs on its own.
  Left out, it applies to all three.
- `given` names scenarios whose steps run first, as if they were written before the scenario's own steps.
  A given scenario brings its own given scenarios, and each scenario runs once, in the order it is first named.
- `steps` are performed in order.
  Variables carry over from the given scenarios.

A given scenario runs whatever its own `consumers` says.

## Fixtures

Before anything else, a loader replaces each object that has a `$fixture` key by the value at that path in `fixtures.json`.
A path is keys joined by dots, where a number indexes an array, as in `cases.one-study.studies.0`.
When the object has other keys and the fixture is an object, the other keys are laid over the fixture's, without merging deeper.
The innermost `$fixture` is filled in first.

```json
{ "$fixture": "cases.one-study.report", "status": "final" }
```

Each case in `fixtures.json` has the same case twice.
`facts` is what a page knows, in the named facts of [the protocol](../spec/protocol.md#case-facts), which are also the arguments of the client's `openReport`.
`report`, `patient` and `studies` are those facts as FHIR resources, and `update` has the parts of an update for that report.
`report` leaves out `status` and `presentedForm`, which each scenario adds.

## Steps

Each step has an `actor`, which is `subscriber`, `hub` or `roy`, and one thing that the actor does.

| Step                                                          | Meaning                                                          |
| ------------------------------------------------------------- | ---------------------------------------------------------------- |
| `{ "actor": "subscriber", "request": { ... } }`               | The subscriber sends an HTTP request.                            |
| `{ "actor": "hub", "response": { ... } }`                     | The hub answers the latest request.                              |
| `{ "actor": "subscriber", "socket": "open", "url": pattern }` | The subscriber opens a WebSocket at this address.                |
| `{ "actor": "hub", "socket": "closed" }`                      | The socket closes, and it was not the subscriber that closed it. |
| `{ "actor": "subscriber", "socket": "closed" }`               | The subscriber closes the socket, as when its page goes away.    |
| `{ "actor": "hub", "frame": pattern }`                        | The hub sends this frame on the socket.                          |
| `{ "actor": "subscriber", "frame": pattern }`                 | The subscriber sends this frame on the socket.                   |
| `{ "actor": "subscriber", "intent": { ... } }`                | The page does something that puts nothing on the wire.           |
| `{ "actor": "roy", "action": name }`                          | Roy, or its user, does something.                                |
| `{ "actor": "roy", "sees": outcome, "event": pattern }`       | Roy learns how an update ended.                                  |

### Requests and responses

A `request` has a `method`, `GET` or `POST`, and a `path` on the hub's address.
A name in braces in the path stands for a variable, as in `/hub/{topic}`.
`bearer` is the token of the `Authorization: Bearer` header.
`json` is the body, sent with `Content-Type: application/json`.
`form` is the body as an object of fields, sent with `Content-Type: application/x-www-form-urlencoded`.
Every request, and the WebSocket, carries the subscriber's `Origin`, which the hub must allow.
`origin` gives one request another `Origin`, to show that the hub refuses it.

A `response` is the hub's answer to the latest request step.
Other steps may stand between the two, as when Roy's user approves a pairing.
`status` must be equal, and `json` is matched against the body.

### Frames

A frame is one WebSocket message, as JSON.
The hub's frames must arrive in the order of the steps, with no other frame between them.
The same holds for the subscriber's frames when a subscriber is under test.
Frames in one direction are not ordered against frames in the other, or against requests, beyond what the protocol itself forces.

A runner that plays the subscriber fails when a frame from the hub is left over that no step has, also at the moment it opens the socket again.
When the subscriber closes the socket, the hub has seen it close before the next step.
A runner that plays the subscriber waits for the closing handshake to be sure of that.

When the hub closes the socket, or the connection is cut, the subscriber learns of it at the step where the socket closes, and not before.
A connection that is cut without a word is noticed late, so for a while a subscriber acts as if its socket were still open.
Where the step stands says which a scenario shows.
What the page does at an earlier step, it does without knowing that the socket is gone, and what it does at a later step, it does knowing.
The two are different exchanges, as `07-drop-unnoticed-mid-sign` and `07-drop-mid-sign` show for a sign.
A runner that drives the client keeps the close from the client until that step.
A person at a page cannot act before the browser has noticed, so a scenario where the page acts first does not list `page`.

### Intents

A subscriber step may carry `intent`, which says what the page does at that step.
A runner that plays the subscriber itself ignores intents.
A runner that drives a page performs the intent, and then expects the rest of the step from the page.

| Intent                                | What the page does                                                                      |
| ------------------------------------- | --------------------------------------------------------------------------------------- |
| `{ "do": "connect" }`                 | Connects to Roy, as from a click. It pairs, starts a session and subscribes on its own. |
|                                       | A page that connected before asks again, as its "Connect to Roy" button does.           |
|                                       | With `"takeOver": true` it takes the link over from another window.                     |
| `{ "do": "open", "case": name }`      | Opens the case `cases.<name>.facts` of the fixtures as a report.                        |
| `{ "do": "close" }`                   | Closes the report.                                                                      |
| `{ "do": "succeed" }`                 | Performs the update that Roy sent, a draft or a status change, with success.            |
| `{ "do": "fail", "message": text }`   | Fails at the update, with this reason.                                                  |
| `{ "do": "refuse", "message": text }` | Refuses the update, with this reason.                                                   |
| `{ "do": "stall" }`                   | Does not finish the update yet. A later step may still end it.                          |
| `{ "do": "reload" }`                  | Reloads: the page goes away without a close, and connects again with what a tab keeps.  |
|                                       | On the step where its socket closes, the hub has seen the socket go before the page     |
|                                       | is back. On any other step the page is back first, and a later step closes the socket.  |
| `{ "do": "lose-socket" }`             | Loses its socket before the hub does: the subscriber takes the socket for closed and    |
|                                       | connects again, while the hub holds it until a later step closes it.                    |

The page begins to handle an update when it arrives, and ends it at the step with the intent.
That is how a scenario says that a second draft arrives while the first is still being stored.
Steps without an intent follow from an earlier intent or from the protocol, as a reconnect does.

Any intent may carry `"window": "second"`.
The page then does it in a second window of the same browser, which shares the pairing of the first and has its own tab storage.
The wire steps stay one sequence, since a topic has one subscription at a time.

### Roy's actions

These are abstract.
Each harness maps them to the controls of its own hub and editor.

| Action                                       | Meaning                                                                                 |
| -------------------------------------------- | --------------------------------------------------------------------------------------- |
| `approve-pairing`                            | Roy's user approves the pairing request that is waiting.                                |
| `deny-pairing`                               | Roy's user denies it.                                                                   |
| `ignore-pairing`                             | Nobody decides, and the hub's time for a decision runs out.                             |
| `send-text`                                  | Roy publishes a draft with `text`.                                                      |
| `sign`, `preliminary`, `addendum`, `discard` | Roy publishes that status change, with `text` if given, or else with the text it holds. |
| `retry`                                      | Roy publishes the latest status change again, as the same event.                        |
| `drop-socket`                                | The subscriber's socket is cut, as a lost connection would.                             |
| `drop-socket-after-next-event`               | The socket is cut right after the hub has sent the next event on it.                    |
| `forget-pairings`                            | The hub forgets every pairing, which ends the subscriptions under them.                 |
| `expire-tokens`                              | Every token stops working, as when its time is up. Open sockets stay.                   |
| `restart`                                    | Roy restarts: the subscriptions end, and the next session has a new, empty topic.       |
| `wrong-hub-proof`                            | From now on the hub's session answers carry a `hubProof` that does not verify.          |
| `send-frame`                                 | The hub sends `frame` on the socket as it is, whatever it holds.                        |

A step with `"refused": true` says that Roy cannot do this now.
The harness checks that, and nothing reaches the wire.

A hub is never asked for `wrong-hub-proof` or `send-frame`.
They occur only in scenarios that do not list `hub`, where they make the stand-in misbehave towards a subscriber.

### What Roy sees

`sees` is how an update ended for Roy, by the rules in [confirming a status change](../spec/protocol.md#confirming-a-status-change).
`event` is the `id` of the update.

| `sees`        | Meaning                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------- |
| `confirmed`   | A draft got any 2xx. A status change got a 200, or a close that names the status event.     |
| `failed`      | The update got an error status or a `syncerror`, or the subscriber answered a status change |
|               | with 202. `reason` is matched against the reason given.                                     |
| `unconfirmed` | Nothing came within the hub's time for an answer, or the report closed without the change.  |

## Patterns

Every `json`, `form`, `bearer`, `url`, `frame`, `event` and `reason` is a pattern.
A pattern is JSON that the actual value is compared with.

- A string, number, boolean or `null` must be equal.
- An object must be an object that has each of the pattern's fields, each matching.
  Fields that the pattern does not name are ignored.
- An array must be an array of the same length, each entry matching the pattern's entry at that place.
- An object with one of the keys below is a matcher.

| Matcher               | Matches                                                                                          | What a runner sends for it                               |
| --------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| `{ "$like": sample }` | Any value of the sample's JSON type.                                                             | The sample.                                              |
| `{ "$new": name }`    | A string that is not empty and is not the value of any variable. It becomes the variable `name`. | 32 random bytes as base64url, which become the variable. |
| `{ "$var": name }`    | The value of the variable `name`.                                                                | That value.                                              |
| `{ "$proof": side }`  | The proof of that side, `hub` or `client`.                                                       | That proof.                                              |
| `{ "$base64": text }` | The text as UTF-8 in base64, as report text travels.                                             | That base64.                                             |
| `{ "$hub": path }`    | The address of the hub under test with this path, as in `http://127.0.0.1:44769/hub`.            | That address.                                            |
| `{ "$absent": true }` | No value: the field is not there.                                                                | Nothing: the field is left out.                          |

A runner that plays an actor makes that actor's messages from the same patterns, by the third column.

Variables are strings, and a `$new` for a name that is already set replaces its value.
Within one message every `$new` is taken first, so a `$var` or a `$proof` sees what the same message captures, wherever it stands.
A message that does not match captures nothing.

A proof is computed as in [proofs](../spec/protocol.md#proofs), from the variables `secret`, `clientNonce` and `hubNonce` and the `Origin` of the subscriber's requests.
The scenarios capture those three under these names.

## Timing

No step names a time.
Where a scenario waits for a timeout of the hub, it says so as a step: `ignore-pairing` waits out the time for a pairing decision, and `sees` with `unconfirmed` waits out the time for an answer.
A harness makes that wait short without making the hub impatient towards a subscriber that is merely slow.
The stand-in waits 50 milliseconds for a pairing decision in the scenarios that have `ignore-pairing`.
At a `sees` step with `unconfirmed` it ends the time for an answer there and then, and the timeout itself keeps its 10 seconds.
So an answer never comes too late because the machine is slow.

A client that is refused a subscription pauses before it asks once more, and that pause is not a step either.
What a scenario has between the two requests, such as the earlier socket closing, has happened when the second request is sent.
A runner that drives the client holds each subscribe request of the client until the step that has it, so the client's pause can be as short as 10 milliseconds, as it is here.
A request that is still held after the last step fails the run, as one that the scenario does not have.
A page that is replayed pauses for as long as its client does.

A runner waits several seconds for each expected message, and fails the step when none comes.
That wait is only sat through when a run fails.
After the last step it waits a short moment, and fails if anything arrived that the scenario does not have.
That is how a scenario says that a side sends nothing more, as when a subscriber must stop.
It is the only wait that a passing run sits through, 150 milliseconds here, and a slow machine can only make it miss a late message, never fail a run that is right.

A `sees` step takes the next ending of that update that Roy has not seen yet.
An update can end twice, as when a status change is not confirmed in time and a late 200 confirms it after all.

## Running a hub against the scenarios

Run every scenario that lists `hub`, each against a fresh hub that knows no pairing and has no report open.

- Send each subscriber step as it is written, making the message from its pattern, and skip its intent.
- Check each hub step against what the hub sent.
- Map each Roy step to the hub's own controls.

Here this is `src/scenarios/hub.test.ts`, with the stand-in as the hub.

```sh
pnpm exec vitest run src/scenarios/hub.test.ts
```

## Running the client against the scenarios

`src/scenarios/client.test.ts` runs every scenario that lists `client`.
It performs each intent with the real client, and Roy's steps with the stand-in hub.
It reads what the client put on the wire from the hub, and checks it against the subscriber steps.
The hub steps are checked too.

```sh
pnpm exec vitest run src/scenarios/client.test.ts
```

A subscriber may read from the hub at any time.
So when a subscriber is under test, a `GET` that the scenario does not have at that point is let by.
Every other request, and every frame, must be the next one in the scenario.

## Replaying a scenario against a page

The stand-in hub replays a scenario against whatever subscriber connects, such as a page in a browser.

```sh
pnpm run hub --scenario 04-draft-saved
```

The stand-in performs Roy's steps, prints what the page should do at each step with an intent, and watches the wire.
It then prints that the page followed the scenario, or the step and the field where the page diverged.
It never prints the contents of a message.
Started with `--scenario`, it then exits with 0 when the page followed the scenario and with 1 when it diverged, and it refuses a name it does not know with 2 before it listens.
At the prompt, `scenarios` lists the scenarios for a page, and `scenario <name>` replays one without exiting.

A replay first forgets every pairing and restarts Roy, so the page has to connect again.
The page must open the case that the scenario names, with the facts in `fixtures.json` and nothing stored for the report yet.
The [example page](../example/README.md#replaying-a-scenario) can be driven through a replay by hand.
The steps of the given scenarios only set the scene: what does not fit them is passed over, so a page that first tries an old pairing still gets to the start.
The scenario's own steps are held to strictly, so start the scenarios about pairing and sessions from a page that holds no pairing.

The stand-in waits 120 seconds for the page at each step, which `--patience <seconds>` changes.
A scenario with `ignore-pairing` takes as long as `--pairing-timeout`.

## The scenarios

| Files | Show                                                                                              |
| ----- | ------------------------------------------------------------------------------------------------- |
| `01`  | A pairing that is approved, denied, or not decided in time.                                       |
| `02`  | A session with its subscription, a pairing the hub forgot, and a hub proof that is wrong.         |
|       | After a forgotten pairing the subscriber pairs again only when its user asks.                     |
| `03`  | Opening a report with one study, with several, and with existing draft text.                      |
| `04`  | A draft that is stored, one that fails, and a second draft before the first is answered.          |
| `05`  | Sign, preliminary, addendum and discard, each confirmed and closed by a close that names it.      |
| `06`  | A sign that is refused with a reason, one that gets no answer, and one retried under the same id. |
|       | A sign that a 202 or a `syncerror` does not confirm, and a late 200 that does.                    |
|       | A close confirms only by naming the status event: one with the status that Roy asked for and no   |
|       | name does not, one that names another event does not, and one that names it does without a 200.   |
|       | One status change at a time, and a new sign after a newer draft.                                  |
|       | A retry that stays allowed when the page opens the same report again.                             |
|       | Nothing but a retry after a sign that was not confirmed, until it has failed for certain.         |
|       | Nothing at all after a sign that was confirmed, also when the report is opened again.             |
|       | A close from the page that waits for the sign it is performing, and then names it.                |
| `07`  | A socket that drops while a draft is stored, and while a sign is performed.                       |
|       | A sign that is performed before the subscriber has noticed the drop.                              |
|       | A reload of the page, a token that expired, and a restart of Roy.                                 |
|       | A page that loads again before the hub has seen its old socket close, and is refused once.        |
|       | A subscriber that connects again before the hub has seen its lost socket close, likewise.         |
| `08`  | A close for a report that is not open, and an update that a subscriber publishes.                 |
|       | An update for a report that the subscriber does not have open.                                    |
| `09`  | An unknown event name and an unknown frame, from either side, and requests that the hub refuses.  |
| `10`  | A close from the page while Roy has unsent edits.                                                 |
| `11`  | A second window that is refused twice, a moment apart, while the first holds the subscription.    |
|       | A takeover, after which the first window is told, stops, and stays away from a free topic.        |
|       | A takeover while a sign is unanswered, which only a retry to the new subscription resolves.       |
