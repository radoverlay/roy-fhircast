// The example subscriber: a tiny fake worklist that links the case on screen to Roy.
// Read it from the top: a fake backend, the link to Roy, then the page itself.

import {
  ACTION_STATUS,
  type Case,
  connect,
  Failure,
  type Link,
  type LinkState,
  Refusal,
  type ReportStatus,
  type StatusAction,
} from "../src/client/index.ts";

const element = (id: string) => document.getElementById(id)!;

// The fake backend. It stands in for the subscriber's server, which is the system of record:
// it stores each draft, and performs each sign under the subscriber's own session.

const chosen = (name: string) =>
  document.querySelector<HTMLSelectElement | HTMLInputElement>(`[name="${name}"]`)!.value;

/** Shows the buttons that decide one request by hand, and gives the outcome that is clicked. */
function decided(): Promise<string> {
  const waiting = element("waiting");
  waiting.hidden = false;
  return new Promise((resolve) => {
    waiting.addEventListener("click", function pick({ target }) {
      if (!(target instanceof HTMLButtonElement)) return;
      waiting.removeEventListener("click", pick);
      waiting.hidden = true;
      resolve(target.value);
    });
  });
}

/**
 * Takes the outcome that the page's switches say for saving a draft, or for a status change.
 * A request that nobody decides stays unanswered, which is how to stall one.
 */
async function outcome(of: "save" | "sign") {
  const mode = chosen(of) === "ask" ? await decided() : chosen(of);
  // The client tells Roy the reason, and Roy shows it, so it holds no patient data.
  if (mode === "refuse") throw new Refusal(chosen("reason"));
  if (mode === "fail") throw new Failure(chosen("reason"));
}

const backend = {
  reports: new Map<string, { status: ReportStatus; text?: string; savedAt: Date }>(),
  /** The status changes performed, by the id of the event that asked for each. */
  changes: new Map<string, { reportId: string; action: StatusAction; at: Date }>(),

  async saveDraft(reportId: string, text: string) {
    await outcome("save");
    this.reports.set(reportId, { status: ACTION_STATUS.draft, text, savedAt: new Date() });
  },

  async changeStatus(eventId: string, reportId: string, action: StatusAction, text?: string) {
    await outcome("sign");
    // Roy retries under the same event id, and a retried sign must not sign twice.
    if (this.changes.has(eventId)) return;
    const at = new Date();
    this.changes.set(eventId, { reportId, action, at });
    this.reports.set(reportId, {
      // The status that the next open of the report carries.
      status: ACTION_STATUS[action],
      // A discard carries no text.
      text: text ?? this.reports.get(reportId)?.text,
      savedAt: at,
    });
  },
};

// The link to Roy.

// The address is relative to this script, since the static build puts the page elsewhere.
const { cases }: { cases: Record<string, { facts: Case }> } = await (
  await fetch(new URL("../scenarios/fixtures.json", import.meta.url))
).json();
/** The case on screen. The address names it, so that a reload shows the same case again. */
let onScreen: Case | undefined;
/** The report that this page has open at Roy. A sign ends that, and so does a takeover. */
let atRoy: Link["report"];

const link = await connect({
  app: { name: "Example Worklist", version: "0.0.0" },
  user: { name: "Kim Example", email: "kim@example.org" },
  // On page load the client connects only when no prompt would appear. A click does the rest.
  interactive: false,
  onState: showState,
  onReport(report) {
    atRoy = report;
    // After a reload or a navigation the client finds the report that this tab had open
    // before. When that is not the case on screen, Roy is told that it closed.
    if (report && report.id !== onScreen?.report.id) void link.closeReport();
    render();
  },
});

element("connect").addEventListener("click", () => void link.connect());
// Roy is linked to one window at a time, and only a click takes the link from another one.
element("link-here").addEventListener("click", () => void link.connect({ takeOver: true }));
element("forget").addEventListener("click", () => void link.forgetPairing());

link.onReportText(async (text, meta) => {
  await backend.saveDraft(meta.reportId, text);
  render();
});

link.onReportStatus(async (action, meta) => {
  await backend.changeStatus(meta.eventId, meta.reportId, action, meta.text);
  // Once this resolves the client closes the report at Roy, so the case leaves the screen.
  if (onScreen?.report.id === meta.reportId) show(undefined);
  else render();
});

function show(name: string | undefined) {
  onScreen = name === undefined ? undefined : cases[name]?.facts;
  location.hash = onScreen && name ? name : "";
  element("warning").hidden = true;
  render();
}

function openCase(name: string) {
  show(name);
  const facts = onScreen;
  if (!facts) return;
  // The open carries what the backend has stored for the report, if anything.
  const stored = backend.reports.get(facts.report.id);
  const report = { ...facts.report, ...(stored && { status: stored.status, text: stored.text }) };
  // Not awaited: while Roy is not connected the open waits, and the page must not wait with it.
  link.openReport({ ...facts, report }).catch((error: Error) => warn(error.message));
}

function closeCase() {
  show(undefined);
  void link.closeReport();
}

// On every load the page tells Roy which case is on screen, with what the backend has stored.
// Roy may still hold the report from before a reload, and the open brings the two in step.
openCase(location.hash.slice(1));

// The page.

function describe(state: LinkState): string {
  switch (state.status) {
    case "connected":
      return `connected, ${state.user.name} <${state.user.email}> is signed in to ${state.app.name}`;
    case "pairing":
      return "waiting for you to approve this website in Roy";
    case "pairing-needed":
      return state.reason === "not-paired"
        ? "not paired with this browser yet"
        : "did not recognize this browser. Either Roy forgot the pairing, or something other than Roy answered. Connecting again pairs with whatever answers, so go on only if Roy itself then asks you to approve this website";
    case "permission-needed":
      return "the browser may ask for permission to reach Roy";
    case "permission-denied":
      return "the browser blocks this page from reaching Roy";
    case "unreachable":
      return state.permission === "granted"
        ? "not running"
        : "not running, or the browser blocked the call";
    case "linked-elsewhere":
      return "linked in another window";
    case "stopped":
      return state.reason === "replaced"
        ? "no longer linked, since another window took the link"
        : `stopped, ${state.reason}`;
    default:
      return state.status;
  }
}

function showState(state: LinkState) {
  const waiting = !["connecting", "pairing", "connected", "reconnecting"].includes(state.status);
  const elsewhere =
    state.status === "linked-elsewhere" ||
    (state.status === "stopped" && state.reason === "replaced");
  element("connect").hidden = !waiting || elsewhere;
  element("link-here").hidden = !elsewhere;
  element("roy-status").textContent = `Roy: ${describe(state)}`;
}

function warn(message: string) {
  const warning = element("warning");
  warning.textContent = message;
  warning.hidden = false;
}

function node(tag: string, ...children: (string | Node)[]) {
  const made = document.createElement(tag);
  made.append(...children);
  return made;
}

function button(label: string, onClick: () => void) {
  const made = node("button", label);
  made.addEventListener("click", onClick);
  return made;
}

const ACTION_LABEL: Record<StatusAction, string> = {
  preliminary: "signed as preliminary",
  sign: "signed",
  addendum: "addendum signed",
  discard: "discarded",
};

function render() {
  element("worklist").replaceChildren(
    ...Object.entries(cases).map(([name, { facts }]) => {
      const isOpen = facts === onScreen;
      const row = node(
        "tr",
        node("td", name),
        node("td", facts.report.id),
        node("td", facts.patient.name ?? facts.patient.id),
        node("td", facts.studies.map(({ accession }) => accession).join(", ")),
        node("td", backend.reports.get(facts.report.id)?.status ?? "nothing stored"),
        node("td", isOpen ? button("Close", closeCase) : button("Open", () => openCase(name))),
      );
      row.classList.toggle("open", isOpen);
      return row;
    }),
  );

  const stored = onScreen && backend.reports.get(onScreen.report.id);
  element("open-report").textContent = onScreen
    ? `${onScreen.report.id} is on screen, and ${atRoy?.id === onScreen.report.id ? "open" : "not open"} at Roy. Roy is the editor, and this view is read-only.`
    : "No case is open.";
  const draft = element("draft");
  draft.hidden = !onScreen;
  draft.textContent = stored?.text ?? onScreen?.report.text ?? "";
  const saved = element("saved");
  saved.hidden = !onScreen;
  saved.textContent = stored
    ? `Saved at ${stored.savedAt.toLocaleTimeString()}, status ${stored.status}.`
    : "Nothing from Roy is saved yet.";

  element("changes").replaceChildren(
    ...[...backend.changes].map(([eventId, { reportId, action, at }]) =>
      node(
        "li",
        `${at.toLocaleTimeString()}: ${reportId} ${ACTION_LABEL[action]}, event ${eventId}`,
      ),
    ),
  );
}
