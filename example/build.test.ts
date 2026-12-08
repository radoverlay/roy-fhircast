import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildExample } from "./build.ts";

let out: string;
let files: string[];

beforeAll(() => {
  out = mkdtempSync(join(tmpdir(), "example-build-"));
  buildExample(out);
  files = readdirSync(out, { recursive: true, encoding: "utf8" }).map((file) =>
    file.replaceAll("\\", "/"),
  );
}, 60_000);
afterAll(() => rmSync(out, { recursive: true }));

const read = (file: string) => readFileSync(join(out, file), "utf8");
const scripts = () => files.filter((file) => file.endsWith(".js"));
/** Every module specifier in an emitted script: of an import, an export and a dynamic import. */
const specifiers = (file: string) =>
  [...read(file).matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map(([, to]) => to ?? "");

test("the page references a script, a style sheet and fixtures that were built", () => {
  const page = read("index.html");
  const [, script = ""] = /<script type="module" src="([^"]+)">/.exec(page) ?? [];
  const [, sheet = ""] = /<link rel="stylesheet" href="([^"]+)"/.exec(page) ?? [];
  // Relative addresses, since the site is served under a path.
  expect(script).toMatch(/^[^/:]+\/[^:]+\.js$/);
  expect(files).toContain(script);
  expect(files).toContain(sheet);
  const [, fixtures = ""] = /new URL\("([^"]+)", import\.meta\.url\)/.exec(read(script)) ?? [];
  expect(JSON.parse(read(join(dirname(script), fixtures)))).toHaveProperty("cases");
});

test("every import of an emitted script is relative and resolves to an emitted script", () => {
  expect(scripts()).toContain("src/client/index.js");
  const imports = scripts().flatMap((file) => specifiers(file).map((to) => ({ file, to })));
  expect(imports.length).toBeGreaterThan(10);
  // A specifier that ends in `.ts`, or that names a package or a part of Node, is not relative.
  expect(imports.filter(({ to }) => !/^\.{1,2}\/.+\.js$/.test(to))).toEqual([]);
  const missing = imports.filter(
    ({ file, to }) =>
      !files.includes(relative(out, resolve(out, dirname(file), to)).replaceAll("\\", "/")),
  );
  expect(missing).toEqual([]);
});

test("only what the page loads is built", () => {
  const others = files.filter((file) => /\.\w+$/.test(file) && !file.endsWith(".js"));
  expect(new Set(others)).toEqual(new Set(["index.html", "scenarios/fixtures.json", "style.css"]));
  expect(scripts().filter((file) => !/^src\/(client|fhir|protocol)\/\w+\.js$/.test(file))).toEqual([
    "example/page.js",
  ]);
  // The test helpers and the files for Node are beside the client, and no page loads them.
  expect(scripts().filter((file) => /\/(testing|node)\.js$/.test(file))).toEqual([]);
});
