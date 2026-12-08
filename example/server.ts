// Serves the example page for development: `pnpm run example`.
// A browser cannot run TypeScript, so each `.ts` file is served as JavaScript with its types
// stripped, which leaves every line where it was. The import specifiers keep their `.ts` ending,
// and the content type says JavaScript.

import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { extname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** The only directories of the repository that the page needs. */
const SERVED = new Set(["example", "scenarios", "src"]);
const JAVASCRIPT = "text/javascript; charset=utf-8";
const CONTENT_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json",
  ".ts": JAVASCRIPT,
};

/** The file that a URL path names, or undefined when it is outside the served directories. */
function fileAt(pathname: string): string | undefined {
  const file = resolve(ROOT, `.${pathname.endsWith("/") ? `${pathname}index.html` : pathname}`);
  // A path that climbs out of the root starts with `..` here, which is no served directory.
  const [directory = ""] = relative(ROOT, file).split(sep);
  return SERVED.has(directory) && extname(file) in CONTENT_TYPES ? file : undefined;
}

/** Undefined for a path that cannot be decoded. */
function decodedPath(url: string) {
  try {
    return decodeURIComponent(new URL(url, "http://localhost").pathname);
  } catch {
    return undefined;
  }
}

/** Starts the server on `http://localhost`, at a free port when `port` is 0. */
export async function startExampleServer(port = 8000) {
  const server = createServer((request, response) => {
    const answer = (status: number, headers: Record<string, string> = {}, body?: string) =>
      response.writeHead(status, { "Cache-Control": "no-store", ...headers }).end(body);
    const pathname = decodedPath(request.url ?? "/");
    if (pathname === "/") return answer(302, { Location: "/example/" });
    const file = pathname && fileAt(pathname);
    if (!file) return answer(404);
    const type = CONTENT_TYPES[extname(file)] ?? "";
    return void readFile(file, "utf8").then(
      (text) =>
        answer(
          200,
          { "Content-Type": type },
          type === JAVASCRIPT ? stripTypeScriptTypes(text) : text,
        ),
      () => answer(404),
    );
  });
  server.listen(port, "localhost");
  await once(server, "listening");
  const address = server.address();
  if (address && typeof address !== "string") ({ port } = address);
  return {
    origin: `http://localhost:${port}`,
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { port: { type: "string", default: "8000" } } });
  const { origin } = await startExampleServer(Number(values.port));
  console.log(`the example page is at ${origin}`);
}
