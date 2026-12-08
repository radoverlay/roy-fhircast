import { spawnSync } from "node:child_process";
import { request } from "node:http";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startExampleServer } from "./server.ts";

let server: Awaited<ReturnType<typeof startExampleServer>>;

beforeAll(async () => {
  server = await startExampleServer(0);
});
afterAll(() => server.close());

const get = (path: string) => fetch(server.origin + path, { redirect: "manual" });

test("the page is served, and the root leads to it", async () => {
  const root = await get("/");
  expect(root.status).toBe(302);
  expect(root.headers.get("location")).toBe("/example/");
  const page = await get("/example/");
  expect(page.headers.get("content-type")).toContain("text/html");
  expect(await page.text()).toContain('<script type="module" src="page.ts">');
  expect((await get("/example/style.css")).headers.get("content-type")).toContain("text/css");
  expect(await (await get("/scenarios/fixtures.json")).json()).toHaveProperty("cases");
});

test("the page is at localhost and at 127.0.0.1, and under no other name", async () => {
  const { port } = new URL(server.origin);
  expect((await fetch(`http://127.0.0.1:${port}/example/`)).status).toBe(200);
  expect((await fetch(`http://localhost:${port}/example/`)).status).toBe(200);
  const rebound = await new Promise((resolve) => {
    const headers = { Host: `rebound.example.org:${port}` };
    request({ host: "127.0.0.1", port, path: "/example/", headers }, (response) =>
      resolve(response.statusCode),
    ).end();
  });
  expect(rebound).toBe(403);
});

test.each(["/example/page.ts", "/src/client/index.ts", "/src/client/link.ts"])(
  "%s is served as JavaScript, with its imports as they were",
  // The check starts a process, which takes seconds on a machine that is busy.
  { timeout: 30_000 },
  async (path) => {
    const response = await get(path);
    expect(response.headers.get("content-type")).toContain("text/javascript");
    const source = await response.text();
    expect(source).toMatch(/from "\.[^"]+\.ts";/);
    // Node checks the syntax as a module, which fails on any type that is left.
    const check = spawnSync(process.execPath, ["--input-type=module", "--check"], {
      input: source,
      encoding: "utf8",
    });
    expect(check.stderr).toBe("");
    expect(check.status).toBe(0);
  },
);

test.each([
  "/package.json",
  "/src/..%2Fpackage.json",
  "/src/..%2F..%2Fpackage.json",
  "/example/..%5C..%5Cpackage.json",
  "/.gitignore",
  "/scenarios/README.md",
  "/example/missing.ts",
  "/example/server.test.ts/..%2F..%2FREADME.md",
])("%s is not served", async (path) => {
  expect((await get(path)).status).toBe(404);
});
