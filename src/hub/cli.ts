// Drives the stand-in hub by hand: `pnpm run hub`, then `help`.
// It prints event names, ids and statuses, and never the contents of a message.

import { clearLine, createInterface, cursorTo } from "node:readline";
import { parseArgs } from "node:util";
import { ANSWER_TIMEOUT_MS } from "../protocol/constants.ts";
import type { StatusAction } from "../protocol/status.ts";
import { scenariosFor } from "../scenarios/load.ts";
import { replay } from "../scenarios/replay.ts";
import { pairingDesk } from "../scenarios/roy.ts";
import { startHub } from "./hub.ts";
import { printable } from "./printable.ts";
import type { PairingRequest } from "./sessions.ts";
import type { Outcome } from "./types.ts";

const { values: flags } = parseArgs({
  options: {
    port: { type: "string", default: "44769" },
    origin: { type: "string", multiple: true, default: [] },
    pairing: { type: "string", default: "ask" },
    "pairing-timeout": { type: "string", default: "60" },
    pairings: { type: "string" },
    scenario: { type: "string" },
    patience: { type: "string", default: "120" },
  },
});

const terminal = createInterface({ input: process.stdin, output: process.stdout });

let closed = false;

function prompt() {
  if (!closed) terminal.prompt(true);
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

const { pairing } = flags;
const pairingTimeoutMs = Number(flags["pairing-timeout"]) * 1000;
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
  port: Number(flags.port),
  allowedOrigins: flags.origin,
  pairing: decide,
  pairingTimeoutMs,
  pairingsFile: flags.pairings,
  log: ({ what, name, id, status }) =>
    print([what, name, id, status].filter((part) => part !== undefined).join(" ")),
});

function describe(outcome: Outcome) {
  if (outcome.result === "failed") return `failed, ${outcome.reason}`;
  if (outcome.result === "unconfirmed") {
    return outcome.closed
      ? "not confirmed, and the report closed"
      : "not confirmed, retry is offered";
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
  print(`subscribers: ${hub.subscribers.map(({ name }) => name).join(", ") || "none"}`);
  if (!report) return print("no report is open");
  const { id, versionId, status, text = "", statusChange } = report;
  print(`report ${id}, version ${versionId}, status ${status}, ${text.length} characters`);
  if (statusChange) {
    const { action, eventId, result, reason } = statusChange;
    print(`${action} ${eventId}: ${result}${reason ? `, ${reason}` : ""}`);
  }
}

const statusCommand = (action: StatusAction) => ({
  help: "[text]: publish the status change, with this text or else the current one",
  run: (text: string) => follow(action, hub.setStatus(action, text || undefined)),
});

async function replayScenario(name: string) {
  replaying = true;
  try {
    await replay(hub, desk, name, print, {
      timeoutMs: Math.max(pairingTimeoutMs, ANSWER_TIMEOUT_MS) + 5000,
      patienceMs: Number(flags.patience) * 1000,
      quietMs: 500,
    });
  } finally {
    replaying = false;
  }
}

let pasted: string[] | undefined;
let wrongProof = false;

const commands: Record<string, { help: string; run: (argument: string) => unknown }> = {
  state: { help: "show the topic, the subscribers and the open report", run: showState },
  text: {
    help: "<text>: send one line of report text as a draft",
    run: (text) => follow("draft", hub.sendText(text)),
  },
  paste: {
    help: "send the lines that follow as a draft, up to a line that holds only a dot",
    run() {
      pasted = [];
    },
  },
  sign: statusCommand("sign"),
  prelim: statusCommand("preliminary"),
  addendum: statusCommand("addendum"),
  discard: statusCommand("discard"),
  retry: {
    help: "publish the failed or unconfirmed status change again, under the same id",
    run: () => follow("retry", hub.retry()),
  },
  approve: { help: "approve the oldest pending pairing", run: () => decisions.shift()?.(true) },
  deny: { help: "deny the oldest pending pairing", run: () => decisions.shift()?.(false) },
  drop: { help: "cut every socket now", run: hub.fail.dropSockets },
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
    help: "list the scenarios that a page can be checked against",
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
  quit: { help: "stop the hub", run: () => terminal.close() },
};

terminal.on("line", (line) => {
  if (pasted) {
    if (line !== ".") return pasted.push(line);
    follow("draft", hub.sendText(pasted.join("\n")));
    pasted = undefined;
    return prompt();
  }
  const [, name = "", argument = ""] = /^\s*(\S*)\s*(.*)$/.exec(line) ?? [];
  if (name)
    (commands[name] ?? { run: () => print(`unknown command ${name}, try help`) }).run(argument);
  return prompt();
});
terminal.on("close", () => {
  closed = true;
  void hub.close().then(() => process.exit());
});

print(`listening at ${hub.origin}, try help`);
if (flags.scenario) void replayScenario(flags.scenario);
