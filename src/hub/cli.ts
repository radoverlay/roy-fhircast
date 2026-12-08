// Drives the stand-in hub by hand: `pnpm run hub`, then `help`.
// It prints event names, ids and statuses, and never a report, a patient or a study. Of what
// a subscriber sends it prints the name it pairs under and the reason it gives for a failure.

import { clearLine, createInterface, cursorTo } from "node:readline";
import { parseArgs } from "node:util";
import { ANSWER_TIMEOUT_MS } from "../protocol/constants.ts";
import type { StatusAction } from "../protocol/status.ts";
import { scenariosFor } from "../scenarios/load.ts";
import { replay } from "../scenarios/replay.ts";
import { pairingDesk } from "../scenarios/roy.ts";
import { startHub } from "./hub.ts";
import type { PairingRequest } from "./sessions.ts";
import type { Outcome } from "./types.ts";

const USAGE = `Usage: pnpm run hub [flags]

The stand-in hub plays Roy's side, for developing a subscriber without Roy Desktop.
It takes commands at a prompt, and keeps running when its input is not a terminal or ends.

  --port <number>              Listen on this port. 0 picks a free one. Defaults to 44769.
  --origin <origin>            Allow an origin beside the local ones. May be repeated.
  --pairing <mode>             ask at the prompt, which is the default, or always
                               approve, deny or timeout.
  --pairing-timeout <seconds>  How long a pairing request waits for a decision. Defaults to 60.
  --pairings <file>            Keep pairings in a JSON file, so that they survive a restart.
  --scenario <name>            Replay a scenario against the page that connects, then exit
                               with 0 when the page followed it and with 1 when it diverged.
  --patience <seconds>         How long a replay waits for the page at each step.
                               Defaults to 120.
  --help                       Show this text.`;

/** Ends with one line for a flag that cannot be used. */
function refuse(message: string, hint = "try --help"): never {
  console.error(`${message}, ${hint}`);
  process.exit(2);
}

function readFlags() {
  // npm, and a habit from older versions of pnpm, put `--` before the flags of a script.
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  try {
    return parseArgs({
      args,
      options: {
        port: { type: "string", default: "44769" },
        origin: { type: "string", multiple: true, default: [] },
        pairing: { type: "string", default: "ask" },
        "pairing-timeout": { type: "string", default: "60" },
        pairings: { type: "string" },
        scenario: { type: "string" },
        patience: { type: "string", default: "120" },
        help: { type: "boolean", default: false },
      },
    }).values;
  } catch (error) {
    // The first sentence names the flag, and the rest is advice about positional arguments.
    return refuse(error instanceof Error ? (error.message.split(". ")[0] ?? "") : "Bad flags");
  }
}

const flags = readFlags();
if (flags.help) {
  console.log(USAGE);
  process.exit();
}

function numberOf(
  name: "port" | "pairing-timeout" | "patience",
  kind: string,
  fits: (value: number) => boolean,
) {
  const value = flags[name].trim() === "" ? Number.NaN : Number(flags[name]);
  return fits(value) ? value : refuse(`--${name} takes ${kind}`);
}

const port = numberOf(
  "port",
  "a port number, or 0 for a free one",
  (value) => Number.isInteger(value) && value >= 0 && value <= 65_535,
);
const pairingTimeoutMs =
  numberOf("pairing-timeout", "a number of seconds above 0", (value) => value > 0) * 1000;
const patienceMs = numberOf("patience", "a number of seconds above 0", (value) => value > 0) * 1000;
const { pairing } = flags;
if (!["ask", "approve", "deny", "timeout"].includes(pairing)) {
  refuse("--pairing takes ask, approve, deny or timeout");
}
if (flags.scenario !== undefined && !scenariosFor("page").some((s) => s.name === flags.scenario)) {
  refuse(
    "--scenario takes the name of a scenario for a page",
    "start without it and type scenarios for the list",
  );
}

const terminal = createInterface({ input: process.stdin, output: process.stdout });

/** No more input comes, so no prompt is shown. */
let closed = false;
let stopping = false;

function prompt() {
  if (!closed && process.stdout.isTTY) terminal.prompt(true);
}

/**
 * Makes a line that holds strings a peer chose safe to print: control and format characters
 * go, so that a name cannot start a line of its own or move the cursor, and a long line is cut.
 */
function printable(line: string) {
  const clean = line.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");
  return clean.length > 300 ? `${clean.slice(0, 300)}...` : clean;
}

function print(line: string) {
  if (process.stdout.isTTY) {
    clearLine(process.stdout, 0);
    cursorTo(process.stdout, 0);
  }
  console.log(printable(line));
  prompt();
}

const decisions: ((approved: boolean) => void)[] = [];

function ask({ origin, client, signal }: PairingRequest) {
  print(`pairing requested by ${origin} (${client.name}): approve or deny`);
  return new Promise<boolean>((resolve) => {
    decisions.push(resolve);
    // A request that timed out must not take the next approve or deny.
    signal.addEventListener("abort", () => {
      const index = decisions.indexOf(resolve);
      if (index === -1) return;
      decisions.splice(index, 1);
      print(`pairing request by ${origin} timed out`);
    });
  });
}

/** While a scenario is replayed, its steps for Roy decide each pairing. */
const desk = pairingDesk();
let replaying = false;

function decide(request: PairingRequest) {
  if (replaying) return desk.policy();
  if (pairing === "approve" || pairing === "deny") return pairing === "approve";
  // A request that nobody decides is timed out by the hub.
  return pairing === "timeout" ? new Promise<boolean>(() => {}) : ask(request);
}

const hub = await startHub({
  port,
  allowedOrigins: flags.origin,
  pairing: decide,
  pairingTimeoutMs,
  pairingsFile: flags.pairings,
  log: ({ what, name, id, status }) =>
    print([what, name, id, status].filter((part) => part !== undefined).join(" ")),
}).catch((error: NodeJS.ErrnoException) =>
  refuse(
    error.code === "EADDRINUSE"
      ? `port ${port} is in use, by Roy or by another stand-in`
      : `the hub could not listen on port ${port} (${error.code ?? error.name})`,
    "try --port",
  ),
);

/** Stops the hub and ends the process. */
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  closed = true;
  terminal.close();
  await hub.close();
  process.exit(code);
}

function describe(outcome: Outcome) {
  if (outcome.result === "failed") return `failed, ${outcome.reason}`;
  if (outcome.result === "unconfirmed") {
    return outcome.closed ? "not confirmed, and the report closed" : "not confirmed in time";
  }
  return outcome.by === "close" ? "confirmed by close" : `confirmed by ${outcome.status}`;
}

function follow(label: string, outcome: Promise<Outcome>) {
  outcome.then(
    (settled) => print(`${label} ${settled.eventId}: ${describe(settled)}`),
    (error: Error) => print(`${label}: ${error.message}`),
  );
}

function showState() {
  const { report } = hub;
  print(`topic ${hub.topic}`);
  print(`subscriber: ${hub.subscriber?.name ?? "none"}`);
  if (!report) return print("no report is open");
  const { id, versionId, status, text = "", statusChange } = report;
  print(`report ${id}, version ${versionId}, status ${status}, ${text.length} characters`);
  if (statusChange) {
    const { action, eventId, result, reason, unresolved } = statusChange;
    const only = unresolved ? ", only retry is possible" : "";
    print(`${action} ${eventId}: ${result}${reason ? `, ${reason}` : ""}${only}`);
  }
}

const statusCommand = (action: StatusAction, what: string) => ({
  help: `[text]: publish ${what}, with this text or else the current one`,
  run: (text: string) => follow(action, hub.setStatus(action, text || undefined)),
});

function replayScenario(name: string) {
  replaying = true;
  return replay(hub, desk, name, print, {
    timeoutMs: Math.max(pairingTimeoutMs, ANSWER_TIMEOUT_MS) + 5000,
    patienceMs,
    quietMs: 500,
  }).finally(() => {
    replaying = false;
  });
}

let pasted: string[] | undefined;
let wrongProof = false;

const commands: Record<string, { help: string; run: (argument: string) => unknown }> = {
  state: { help: "show the topic, the subscriber and the open report", run: showState },
  text: {
    help: "<text>: send one line of report text as a draft",
    run: (text) =>
      text
        ? follow("draft", hub.sendText(text))
        : print("usage: text <text>, with the report text to send on the same line"),
  },
  paste: {
    help: "send the lines that follow as a draft, up to a line that holds only a dot",
    run() {
      pasted = [];
    },
  },
  sign: statusCommand("sign", "the sign"),
  preliminary: statusCommand("preliminary", "the preliminary sign, also as prelim"),
  addendum: statusCommand("addendum", "the addendum"),
  discard: {
    help: "publish the discard, which carries no text",
    run: () => follow("discard", hub.setStatus("discard")),
  },
  retry: {
    help: "publish the failed or unconfirmed status change again, under the same id",
    run: () => follow("retry", hub.retry()),
  },
  approve: { help: "approve the oldest pending pairing", run: () => decisions.shift()?.(true) },
  deny: { help: "deny the oldest pending pairing", run: () => decisions.shift()?.(false) },
  ignore: {
    help: "let every pending pairing time out now",
    run: hub.fail.expirePairingRequests,
  },
  drop: { help: "cut the socket now", run: hub.fail.dropSockets },
  "drop-next": { help: "cut the socket right after the next event", run: hub.fail.dropOnNextEvent },
  offline: {
    help: "refuse connections, as when Roy is not running",
    run: () => hub.fail.offline(true),
  },
  online: { help: "accept connections again", run: () => hub.fail.offline(false) },
  "wrong-proof": {
    help: "switch a wrong hubProof in the session answer on or off",
    run() {
      wrongProof = !wrongProof;
      hub.fail.wrongHubProof(wrongProof);
      print(`wrong hubProof ${wrongProof ? "on" : "off"}`);
    },
  },
  forget: { help: "forget every pairing", run: () => hub.fail.forgetPairing() },
  expire: { help: "expire every token now", run: hub.fail.expireTokens },
  restart: { help: "restart Roy, with a new and empty topic", run: hub.fail.restart },
  scenarios: {
    help: "list the scenarios that a page can be checked against, which leaves out those for a hub alone",
    run: () => scenariosFor("page").forEach(({ name, title }) => print(`${name}: ${title}`)),
  },
  scenario: {
    help: "<name>: replay the scenario against the page that connects, and say where it diverged",
    run: (name) => void replayScenario(name),
  },
  help: {
    help: "list the commands",
    run: () => Object.entries(commands).forEach(([name, { help }]) => print(`${name} ${help}`)),
  },
  quit: { help: "stop the hub", run: () => void stop() },
};

const ALIASES: Record<string, string> = { prelim: "preliminary" };

terminal.on("line", (line) => {
  if (pasted) {
    if (line !== ".") return pasted.push(line);
    follow("draft", hub.sendText(pasted.join("\n")));
    pasted = undefined;
    return prompt();
  }
  const [, name = "", argument = ""] = /^\s*(\S*)\s*(.*)$/.exec(line) ?? [];
  const command = commands[ALIASES[name] ?? name];
  if (command) command.run(argument);
  else if (name) print(`unknown command ${name}, try help`);
  return prompt();
});
// At a terminal the end of input, as from Ctrl+D or Ctrl+C, stops the hub. Input that is no
// terminal may end at once, as under a process manager or in CI, and the hub then stays up.
terminal.on("close", () => {
  if (process.stdin.isTTY) void stop();
  else closed = true;
});

print(`listening at ${hub.origin}, try help`);
if (flags.scenario !== undefined) void stop((await replayScenario(flags.scenario)) ? 0 : 1);
