import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { buildCase } from "../fhir/build.ts";
import { buildEvent, openContext, parseUpdate } from "../fhir/events.ts";
import { EVENTS, PATHS } from "../protocol/constants.ts";
import { connectClient, type TestClient } from "../client/testing.ts";
import { loadScenarios } from "../scenarios/load.ts";
import { pair, publish, request, startSession, subscribe } from "./testing.ts";

// Each test starts a process, which takes seconds on a machine that is busy.
vi.setConfig({ testTimeout: 30_000 });

const origin = "https://subscriber.example.org";

const resources = buildCase({
  report: { id: "report-1", text: "Vorbefund" },
  patient: { id: "TEST-0001", name: "Test Patient" },
  studies: [{ accession: "ACC-0001" }],
});

const cli = fileURLToPath(new URL("cli.ts", import.meta.url));

let child: ChildProcessWithoutNullStreams | undefined;
/** Resolves with the exit code of the prompt. */
let exited: Promise<unknown[]>;
let output = "";

let client: TestClient | undefined;

afterEach(() => {
  client?.link.disconnect();
  child?.kill();
});

/** Waits until the prompt has printed a match, and gives it. */
async function printed(pattern: RegExp) {
  await expect.poll(() => output, { interval: 10, timeout: 20_000 }).toMatch(pattern);
  return pattern.exec(output);
}

const type = (line: string) => child?.stdin.write(`${line}\n`);

/** Starts the prompt on a free port, and gives the address it listens at. */
async function start(...flags: string[]) {
  output = "";
  child = spawn(process.execPath, [cli, "--port", "0", "--origin", origin, ...flags]);
  exited = once(child, "exit");
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
  });
  return { origin: (await printed(/listening at (\S+),/))?.[1] ?? "" };
}

/** Runs the prompt with flags that end it before it listens. */
function run(...flags: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...flags], {
    encoding: "utf8",
  });
  return { status, stdout, stderr };
}

test("--help lists the flags", () => {
  const { status, stdout, stderr } = run("--help");
  expect(status).toBe(0);
  expect(stderr).toBe("");
  for (const flag of ["port", "origin", "pairing", "pairing-timeout", "pairings", "scenario"]) {
    expect(stdout).toContain(`--${flag} <`);
  }
});

test.each([
  [["--prot", "0"], "Unknown option '--prot', try --help\n"],
  [["--port"], "Option '--port <value>' argument missing, try --help\n"],
  [["--port", "eighty"], "--port takes a port number, or 0 for a free one, try --help\n"],
  [["--port", "70000"], "--port takes a port number, or 0 for a free one, try --help\n"],
  [["--pairing", "maybe"], "--pairing takes ask, approve, deny or timeout, try --help\n"],
  [["--pairing-timeout", "0"], "--pairing-timeout takes a number of seconds above 0, try --help\n"],
  [["--patience", "long"], "--patience takes a number of seconds above 0, try --help\n"],
  [
    ["--scenario", "08-update-from-subscriber"],
    "--scenario takes the name of a scenario for a page, start without it and type scenarios for the list\n",
  ],
])("the flags %j end in one line and no stack trace", (flags, line) => {
  expect(run(...flags)).toEqual({ status: 2, stdout: "", stderr: line });
});

test("a port that is taken ends in one line", async () => {
  const hub = await start();
  const { status, stderr } = run("--port", new URL(hub.origin).port);
  expect(status).toBe(2);
  expect(stderr).toMatch(/^port \d+ is in use, by Roy or by another stand-in, try --port\n$/);
});

test("the hub stays up when its input ends, and takes flags behind a double dash", async () => {
  const hub = await start("--", "--pairing", "approve");
  child?.stdin.end();
  await new Promise((resolve) => child?.stdin.on("close", resolve));
  expect((await pair(hub, { origin })).pairingId).toBeTruthy();
  expect(child?.exitCode).toBeNull();
});

test("a request with a wrong Host or Origin gets a hint that names the header", async () => {
  const hub = await start();
  expect((await fetch(hub.origin + PATHS.configuration)).status).toBe(403);
  await printed(/refused the Origin header is missing/);
  const other = "https://other.example.org";
  expect((await request(hub, PATHS.configuration, { origin: other })).status).toBe(403);
  await printed(/refused the Origin header is not allowed/);
  expect(output).not.toContain(other);
});

test("--pairing-timeout sets how long a pairing request waits", async () => {
  const hub = await start("--pairing-timeout", "0.1");
  await expect(pair(hub, { origin })).rejects.toThrow("408");
  await printed(/pairing request by \S+ timed out/);
});

test("a pairing request that timed out does not take the next decision", async () => {
  const hub = await start();
  const ignored = pair(hub, { origin });
  await printed(/pairing requested by/);
  // Its time is ended by hand, so that the approve below has a whole minute, and not a moment
  // that a busy machine misses.
  type("ignore");
  await expect(ignored).rejects.toThrow("408");
  await printed(/pairing request by \S+ timed out/);
  const pairing = pair(hub, { origin });
  await printed(/timed out[^]*pairing requested by/);
  type("approve");
  expect((await pairing).pairingId).toBeTruthy();
});

test("a name that a page chose cannot forge a line or move the cursor", async () => {
  const hub = await start();
  const name = `Example\npairing requested by https://other.example.org\u001B[2J‮${"x".repeat(500)}`;
  void pair(hub, { origin, client: { name, version: "1.0.0" } }).catch(() => {});
  await printed(/approve or deny|x{50}\.\.\./);
  expect(output).toContain("(Example?pairing requested by https://other.example.org?[2J?xxx");
  expect(output).not.toMatch(/\n\s*pairing requested by https:\/\/other/);
  expect(output).not.toContain("\u001B[2J");
});

test("the prompt drives Roy by hand and prints no contents", async () => {
  const hub = await start();

  const pairing = pair(hub, { origin });
  await printed(/pairing requested by https:\/\/subscriber\.example\.org \(Example Worklist\)/);
  type("approve");
  const session = await startSession(hub, await pairing, { origin });
  const subscriber = await subscribe(hub, session, { origin });
  const open = buildEvent(session["hub.topic"], EVENTS.open, openContext(resources));
  await publish(hub, session, open, origin);
  subscriber.answer((await subscriber.event()).id);

  type("paste");
  type("Befund Zeile eins");
  type("Zeile zwei");
  type(".");
  const draft = await subscriber.event();
  expect(parseUpdate(draft)).toMatchObject({
    action: "draft",
    text: "Befund Zeile eins\nZeile zwei",
  });
  subscriber.answer(draft.id);
  await printed(new RegExp(`draft ${draft.id}: confirmed by 200`));

  type("sign");
  const sign = await subscriber.event();
  expect(parseUpdate(sign)).toMatchObject({
    action: "sign",
    text: "Befund Zeile eins\nZeile zwei",
  });
  subscriber.answer(sign.id, 500, "The report could not be signed.");
  await printed(new RegExp(`sign ${sign.id}: failed, The report could not be signed`));

  type("retry");
  expect((await subscriber.event()).id).toBe(sign.id);
  subscriber.answer(sign.id);
  await printed(new RegExp(`retry ${sign.id}: confirmed by 200`));

  type("state");
  await printed(/report report-1, version \S+, status final, 28 characters/);
  await printed(new RegExp(`sign ${sign.id}: confirmed`));

  type("drop");
  await subscriber.closed;
  type("quit");
  expect(await exited).toEqual([0, null]);
  expect(output).toContain(`answer ${EVENTS.update} ${sign.id} 500`);
  for (const content of ["Befund", "Zeile", "TEST-0001", "Test Patient", "ACC-0001", "Kim"]) {
    expect(output).not.toContain(content);
  }
});

test("text with nothing after it sends no draft, and says how it is used", async () => {
  await start();
  type("text");
  type("  text   ");
  await printed(/(usage: text <text>[^\n]*\n[^]*){2}/);
  type("state");
  await printed(/no report is open/);
  // A draft that was sent would be followed by a line that starts with the word.
  expect(output).not.toMatch(/^(> )?draft/m);
});

const { cases, texts } = loadScenarios().fixtures;
const ONE_STUDY = cases["one-study"]?.facts ?? Object();

test("--scenario replays one scenario, and its exit code says whether the page followed", async () => {
  const hub = await start("--scenario", "04-draft-saved");
  await printed(/the page should now connect to Roy/);
  client = await connectClient(hub);
  client.link.onReportText(() => {});
  await client.link.openReport(ONE_STUDY);
  await printed(/scenario 04-draft-saved: the page followed it/);
  expect(await exited).toEqual([0, null]);

  // No page connects to this one.
  await start("--scenario", "04-draft-saved", "--patience", "0.2");
  await printed(/scenario 04-draft-saved: the page diverged at 01-pair-approved step 1/);
  expect(await exited).toEqual([1, null]);
});

test("a scenario is replayed against a page that follows it", { timeout: 30_000 }, async () => {
  const hub = await start();
  type("scenario 04-draft-saved");
  await printed(/the page should now connect to Roy/);
  client = await connectClient(hub);
  client.link.onReportText(() => {});
  await printed(/the page should now open the case one-study/);
  await client.link.openReport(ONE_STUDY);
  await printed(/the page should now do what Roy sent/);
  await printed(/scenario 04-draft-saved: the page followed it/);

  // The next replay finds a page that holds an old pairing, and a report with a stored draft.
  type("scenario 10-close-with-unsent-edits");
  await client.state("pairing-needed");
  await client.link.connect();
  await printed(/10-close-with-unsent-edits: the page should now open the case one-study/);
  await client.link.openReport(ONE_STUDY);
  await printed(/10-close-with-unsent-edits: the page should now close the report/);
  await client.link.closeReport();
  await printed(/scenario 10-close-with-unsent-edits: the page followed it/);
  expect(output).not.toContain("diverged");
});

test(
  "a replay says where the page diverged, in plain words and without contents",
  {
    timeout: 30_000,
  },
  async () => {
    const hub = await start();
    type("scenarios");
    await printed(/04-draft-saved: Roy sends a draft, and the subscriber stores it/);
    expect(output).not.toContain("08-update-from-subscriber");
    type("scenario 08-update-from-subscriber");
    await printed(/there is no scenario 08-update-from-subscriber for a page/);

    type("scenario 04-draft-saved");
    await printed(/the page should now connect to Roy/);
    client = await connectClient(hub);
    client.link.onReportText(() => {
      throw new Error("A synthetic failure of the page.");
    });
    await client.link.openReport(ONE_STUDY);
    await printed(
      /the page diverged at 04-draft-saved step 3: the subscriber's frame differs: status: expected 200, got another number/,
    );
    for (const content of [
      "synthetic failure",
      texts["draft-1"] ?? "",
      "TEST-MRN",
      "Test Patient",
    ]) {
      expect(output).not.toContain(content);
    }
  },
);
