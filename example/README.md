# Example subscriber page

A minimal subscriber, to read and to try.
It is a tiny fake worklist that links the case on screen to Roy with [the client](../docs/client.md).
There is no framework, no bundler and no dependency.

| File                       | Holds                                                        |
| -------------------------- | ------------------------------------------------------------ |
| [`page.ts`](page.ts)       | The integration: a fake backend, the link to Roy, the page.  |
| [`index.html`](index.html) | The markup, with [`style.css`](style.css).                   |
| [`server.ts`](server.ts)   | A development server that serves the sources to the browser. |
| [`build.ts`](build.ts)     | A build of the page as a static site, for a public address.  |

The cases are the synthetic ones in [`scenarios/fixtures.json`](../scenarios/fixtures.json).
The fake backend lives in the page, has nothing to do with Roy's own servers, and forgets everything on a reload.
A real backend keeps its reports, and checks for a repeated event id itself, as [the duplicate rule](../docs/client.md#the-duplicate-rule) describes.

## Running it

Start the [stand-in hub](../README.md#stand-in-hub) in one terminal and the page in another.

```sh
pnpm run hub
pnpm run example
```

Open `http://localhost:8000`, or pass `--port <number>` after `pnpm run example` for another port.
The page is also served at `http://127.0.0.1:8000`, which the browser and Roy take as another origin, with a pairing of its own.
The server strips the types from each `.ts` file as it serves it, with Node's `stripTypeScriptTypes`, so there is no build step.
It is for development only.

1. Click "Connect to Roy", and type `approve` at the hub's prompt.
   The status line then shows who is signed in on the Roy side.
2. Open a case in the worklist.
3. At the hub's prompt, type `text Some synthetic text` to send a draft, which the page shows as saved.
4. Type `sign`.
   The page records the status change and the case closes.

Reload the page, and it connects again without a new pairing.
The address names the case on screen, so the page shows it again and opens it at Roy again, as [reload](../docs/client.md#reload) advises.
The page says whether the case is open at Roy.

Roy is linked to one window at a time.
Open the page in a second tab, and it says that Roy is linked in another window, with a "Link this window" button.
A click takes the link over, and the first tab then says that it is no longer linked, with the same button.
`help` at the hub's prompt lists the rest, such as `drop` to cut the socket and `offline` to stop answering.

## On a public page

The same page is published at `https://radoverlay.github.io/roy-fhircast/`, once it has been deployed.
There it is a public HTTPS page that reaches a hub on your own machine, which is the setup that [browser access to loopback](../docs/browser.md) is about, and which has not been tried yet.

```sh
pnpm run hub --origin https://radoverlay.github.io
```

The origin is the scheme and the hostname alone, with no path.

1. Open the published page and click "Connect to Roy".
2. The browser is expected to ask for permission to reach your local machine.
   Allow it.
3. The pairing request then appears at the hub's prompt, where you type `approve`.

From there the page works as the local one does.
[What to observe on a public page](../docs/browser.md#what-to-observe-on-a-public-page) lists what to look for.

Every site under `https://radoverlay.github.io` has that one origin, so a hub that allows it allows all of them.
Allow it on the stand-in only.

The deploy is manual.
The [Pages workflow](../.github/workflows/pages.yaml) runs only when a person starts it, so the published page can be older than this directory.

`pnpm run build:example` writes the site to `dist`, which is what the workflow publishes.
A static host cannot strip types, so the build has the compiler emit `page.ts` and every module that it imports as JavaScript, with each import rewritten to the `.js` file.
Every address in the site is relative, so it can be served under any path.

## Seeing every path

The switches under "Fake backend" choose how the page's fake backend takes what Roy sends: it succeeds, fails, is refused, or waits for you to decide.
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

1. Reload the page, so that its fake backend holds nothing, and set both switches to "waits for you to decide".
2. Do what the hub's prompt asks at each step: connect, open the named case, then succeed, fail or refuse with the buttons.
   Where it asks to fail or to refuse with a message, put that message in the text field first.
   Where it asks to leave a request unanswered, click nothing.
3. The hub ends with whether the page followed the scenario, or where it diverged, and exits with 0 or 1 to match.

The scenarios about pairing, `01` and `02-session-wrong-hub-proof`, start from a page that holds no pairing.
For those, click "Forget pairing" before starting the replay, and do not reload afterwards.

This page does not follow `07-reload`.
That scenario describes a page that waits for the client to find its report after a reload, while this page opens the case in its address again on every load.
The replay reports that open as the divergence, and exits with 1.
