import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startExampleServer } from "./server.ts";

let server: Awaited<ReturnType<typeof startExampleServer>>;

beforeAll(async () => {
  server = await startExampleServer(0);
});
afterAll(() => server.close());

const get = (path: string) => fetch(server.origin + path, { redirect: "manual" });

test("the root leads to the page, and the fixtures are served", async () => {
  const root = await get("/");
  expect(root.status).toBe(302);
  expect(root.headers.get("location")).toBe("/example/");
  expect(await (await get("/scenarios/fixtures.json")).json()).toHaveProperty("cases");
});

test.each(["/src/client/index.ts", "/src/client/link.ts"])(
  "%s is served as JavaScript, with its imports as they were",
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
