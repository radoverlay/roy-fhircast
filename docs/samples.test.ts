import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replaceAll("\\", "/");

/**
 * What the samples of a page take for granted: the subscriber's own code.
 * Declared with `var` and `function`, which may follow their use.
 */
const ASSUMED: Record<string, string> = {
  "docs/client.md": `
    declare var connectButton: HTMLButtonElement;
    declare var linkHereButton: HTMLButtonElement;
    declare var statusLine: HTMLElement;
    declare var linkedBadge: HTMLElement;
    type Facts = import("${ROOT}src/client/index.ts").Case;
    type Outcome = "done" | "locked" | "unavailable";
    type Change = { eventId: string; reportId: string; action: string; outcome: Outcome };
    type Transaction = {
      findStatusChange(eventId: string): Promise<Change | undefined>;
      storeReport(reportId: string, status: string, text?: string): Promise<Outcome>;
      insertStatusChange(change: Change): Promise<void>;
    };
    declare var db: { transaction<T>(run: (tx: Transaction) => Promise<T>): Promise<T> };
    declare function showWarning(problem: unknown): void;
    declare function caseOnScreen(): Facts | undefined;
    declare function saveDraft(reportId: string, text: string): Promise<void>;
    declare function loadStored(reportId: string): Promise<Pick<Facts["report"], "status" | "text">>;
    declare function changeStatus(
      eventId: string,
      reportId: string,
      action: string,
      text?: string,
    ): Promise<Outcome>;
  `,
};

const SAMPLE = /^```ts\n(.*?)^```$/gms;

/** The samples of a page as modules: a sample that starts with an import starts a new one. */
function modules(page: string): string[] {
  const text = readFileSync(ROOT + page, "utf8").replaceAll("\r\n", "\n");
  const found: string[] = [];
  for (const [, sample = ""] of text.matchAll(SAMPLE)) {
    if (sample.startsWith("import ") || found.length === 0) found.push("");
    found[found.length - 1] += sample;
  }
  // A sample imports from a copy of this repository beside the page.
  return found.map((module) => module.replaceAll('"./roy-fhircast/', `"${ROOT}`) + ASSUMED[page]);
}

/** Type checks the files, each given as a name and its text, and gives the compiler's result. */
function check(files: Record<string, string>) {
  // Inside the repository, where the compiler finds the installed types, and apart for each run.
  const cache = `${ROOT}node_modules/.cache/`;
  mkdirSync(cache, { recursive: true });
  const out = `${mkdtempSync(`${cache}doc-samples-`)}/`;
  for (const [file, text] of Object.entries(files)) writeFileSync(out + file, text);
  const config = {
    extends: `${ROOT}tsconfig.json`,
    compilerOptions: { noUnusedLocals: false, noUnusedParameters: false },
    include: [],
    files: Object.keys(files),
  };
  writeFileSync(`${out}tsconfig.json`, JSON.stringify(config));
  const tsc = `${ROOT}node_modules/typescript/bin/tsc`;
  const checked = spawnSync(process.execPath, [tsc, "--project", out], { encoding: "utf8" });
  rmSync(out, { recursive: true });
  return checked;
}

test("every TypeScript sample in the docs passes the type check", { timeout: 60_000 }, () => {
  const files = Object.keys(ASSUMED).flatMap((page) =>
    modules(page).map((module, index) => [
      `${page.replaceAll(/\W/g, "-")}-${index + 1}.mts`,
      module,
    ]),
  );
  // The guide has its samples for a page, and one more for a test in Node.
  expect(files).toHaveLength(2);
  const checked = check(Object.fromEntries(files));
  expect(checked.stdout + checked.stderr).toBe("");
  expect(checked.status).toBe(0);
});

test("a sample that is wrong fails the type check", { timeout: 60_000 }, () => {
  const sample = `import { connect } from "${ROOT}src/client/index.ts";\nawait connect({});\n`;
  const checked = check({ "wrong.mts": sample });
  expect(checked.status).not.toBe(0);
  expect(checked.stdout).toContain("wrong.mts");
});
