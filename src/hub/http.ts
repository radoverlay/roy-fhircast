import type { IncomingMessage, ServerResponse } from "node:http";

/** `after` runs once the answer is sent. */
export type Reply = { status: number; body?: unknown; after?: () => void };

const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

/** Any local development origin is allowed, plus the listed ones. */
export function originAllowed(origin: string, listed: string[]) {
  return LOCAL_ORIGIN.test(origin) || listed.includes(origin);
}

export const MAX_BODY_BYTES = 1024 * 1024;

/** The request body as text, or undefined for one over the limit, which is read to its end. */
export async function readBody(request: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  return size > MAX_BODY_BYTES ? undefined : Buffer.concat(chunks).toString();
}

export function send(response: ServerResponse, { status, body }: Reply) {
  response.statusCode = status;
  if (body === undefined) return response.end();
  response.setHeader("Content-Type", "application/json");
  return response.end(JSON.stringify(body));
}
