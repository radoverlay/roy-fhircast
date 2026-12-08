# Example subscriber page

A minimal subscriber, to read and to try.
It is a tiny fake worklist that links the case on screen to Roy with [the client](../docs/client.md).
There is no framework, no bundler and no dependency.

| File                       | Holds                                                        |
| -------------------------- | ------------------------------------------------------------ |
| [`page.ts`](page.ts)       | The integration: a fake backend, the link to Roy, the page.  |
| [`index.html`](index.html) | The markup, with [`style.css`](style.css).                   |
| [`server.ts`](server.ts)   | A development server that serves the sources to the browser. |

The cases are the synthetic ones in [`scenarios/fixtures.json`](../scenarios/fixtures.json).
The backend lives in the page and forgets everything on a reload.

## Running it

Start the [stand-in hub](../README.md#stand-in-hub) in one terminal and the page in another.

```sh
pnpm run hub
pnpm run example
```

Open `http://localhost:8000`, or pass `--port <number>` after `pnpm run example` for another port.
The server strips the types from each `.ts` file as it serves it, with Node's `stripTypeScriptTypes`, so there is no build step.
It is for development only.

1. Click "Connect to Roy", and type `approve` at the hub's prompt.
   The status line then shows who is signed in on the Roy side.
2. Open a case in the worklist.
3. At the hub's prompt, type `text Some synthetic text` to send a draft, which the page shows as saved.
4. Type `sign`.
   The page records the status change and the case closes.

Reload the page, and it connects again without a new pairing.
`help` at the hub's prompt lists the rest, such as `drop` to cut the socket and `offline` to stop answering.

## Seeing every path

The switches under "Fake backend" choose how the backend takes what Roy sends: it succeeds, fails, is refused, or waits for you to decide.
A failure or a refusal reaches Roy with the reason in the text field, which the hub's prompt prints.
After a failed sign, set the switch back and type `retry` at the hub's prompt.
The sign arrives again under the same event id, and the list of status changes shows it once.

With "waits for you to decide", each request shows three buttons and stays unanswered until you click one.
Leave it alone to see what Roy does without an answer.

## Replaying a scenario

The stand-in hub can check the page against a [scenario](../scenarios/README.md#replaying-a-scenario-against-a-page).

```sh
pnpm run hub --scenario 06-sign-retried
```

1. Reload the page, so that the backend holds nothing, and set both switches to "waits for you to decide".
2. Do what the hub's prompt asks at each step: connect, open the named case, then succeed, fail or refuse with the buttons.
   Where it asks to fail or to refuse with a message, put that message in the text field first.
   Where it asks to leave a request unanswered, click nothing.
3. The prompt ends with whether the page followed the scenario, or where it diverged.

The scenarios about pairing, `01` and `02-session-wrong-hub-proof`, start from a page that holds no pairing.
For those, click "Forget pairing" before starting the replay, and do not reload afterwards.
