import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { buildCase } from "../fhir/build.ts";
import { buildEvent, openContext, parseUpdate } from "../fhir/events.ts";
import { EVENTS } from "../protocol/constants.ts";
import { pair, publish, startSession, subscribe } from "./testing.ts";

const origin = "https://subscriber.example.org";

const resources = buildCase({
  report: { id: "report-1", text: "Vorbefund" },
  patient: { id: "TEST-0001", name: "Test Patient" },
  studies: [{ accession: "ACC-0001" }],
});

let child: ChildProcessWithoutNullStreams;
let output = "";

afterEach(() => child.kill());

/** Waits until the prompt has printed a match, and gives it. */
async function printed(pattern: RegExp) {
  await expect.poll(() => output, { interval: 10, timeout: 5000 }).toMatch(pattern);
  return pattern.exec(output);
}

const type = (line: string) => child.stdin.write(`${line}\n`);

test("the prompt drives Roy by hand and prints no contents", async () => {
  const cli = fileURLToPath(new URL("cli.ts", import.meta.url));
  child = spawn(process.execPath, [cli, "--port", "0", "--origin", origin]);
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
  });
  const hub = { origin: (await printed(/listening at (\S+),/))?.[1] ?? "" };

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
  await once(child, "exit");
  expect(output).toContain(`answer ${EVENTS.update} ${sign.id} 500`);
  for (const content of ["Befund", "Zeile", "TEST-0001", "Test Patient", "ACC-0001", "Kim"]) {
    expect(output).not.toContain(content);
  }
});
