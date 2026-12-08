// Builds the example page as a static site, for a server that cannot strip types as
// `server.ts` does: `pnpm run build:example`.
// The compiler emits `page.ts` and every module that it imports as JavaScript, in the layout of
// the repository, so the page's relative addresses hold and the site works under any path.

import { spawnSync } from "node:child_process";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Writes the site into `out`, which it empties first. */
export function buildExample(out: string) {
  rmSync(out, { recursive: true, force: true });
  const tsc = `${ROOT}node_modules/typescript/bin/tsc`;
  const project = `${ROOT}example/tsconfig.build.json`;
  const emitted = spawnSync(process.execPath, [tsc, "--project", project, "--outDir", out], {
    encoding: "utf8",
  });
  if (emitted.status !== 0) throw new Error(emitted.stdout + emitted.stderr);
  // The page sits at the root of the site, one directory above its script.
  const page = readFileSync(`${ROOT}example/index.html`, "utf8");
  writeFileSync(`${out}/index.html`, page.replace('src="page.ts"', 'src="example/page.js"'));
  cpSync(`${ROOT}example/style.css`, `${out}/style.css`);
  cpSync(`${ROOT}scenarios/fixtures.json`, `${out}/scenarios/fixtures.json`);
}

if (import.meta.main) buildExample(`${ROOT}dist`);
