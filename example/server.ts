// Serves the example page for development: `pnpm run example`.
// A browser cannot run TypeScript, so each `.ts` file is served as JavaScript with its types
// stripped, which leaves every line where it was. The import specifiers keep their `.ts` ending,
// and the content type says JavaScript.

import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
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

/**
 * Starts the server at a free port when `port` is 0.
 * It listens on both loopback addresses, since `localhost` is `::1` on one system and
 * `127.0.0.1` on the next, and on nothing that another machine can reach.
 */
export async function startExampleServer(port = 8000) {
  const serve: RequestListener = (request, response) => {
    const answer = (status: number, headers: Record<string, string> = {}, body?: string) =>
      response.writeHead(status, { "Cache-Control": "no-store", ...headers }).end(body);
    // Another name that resolves to this machine is refused, which stops DNS rebinding.
    const hosts = [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`];
    if (!hosts.includes(request.headers.host ?? "")) return answer(403);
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
  };
  async function listen(address: string) {
    const server = createServer(serve).listen(port, address);
    await once(server, "listening");
    return server;
  }
  const servers = [await listen("127.0.0.1")];
  const bound = servers[0]?.address();
  if (bound && typeof bound !== "string") ({ port } = bound);
  try {
    servers.push(await listen("::1"));
  } catch (error) {
    // A machine without IPv6 has no `::1`, and the page is then at 127.0.0.1 alone.
    if (Object(error).code !== "EADDRNOTAVAIL") throw error;
  }
  return {
    origin: `http://localhost:${port}`,
    async close() {
      await Promise.all(
        servers.map((server) => {
          server.closeAllConnections();
          return once(server.close(), "close");
        }),
      );
    },
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    // npm puts `--` before the flags of a script.
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: { port: { type: "string", default: "8000" } },
  });
  const { origin } = await startExampleServer(Number(values.port));
  console.log(
    `the example page is at ${origin}, and at ${origin.replace("localhost", "127.0.0.1")}`,
  );
}
