import type { IncomingMessage, ServerResponse } from "node:http";

/** `after` runs once the answer is sent. */
export type Reply = { status: number; body?: unknown; after?: () => void };

const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

/** Any local development origin is allowed, plus the listed ones. */
export function originAllowed(origin: string | undefined, listed: string[]): origin is string {
  return origin !== undefined && (LOCAL_ORIGIN.test(origin) || listed.includes(origin));
}

export const MAX_BODY_BYTES = 1024 * 1024;

export class BodyTooLarge extends Error {}

/** The request body as text. A body over the limit is read to its end, and not kept. */
export async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new BodyTooLarge();
  return Buffer.concat(chunks).toString();
}

/** Undefined for a body that is not JSON. */
export function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

export function send(response: ServerResponse, { status, body }: Reply) {
  response.statusCode = status;
  if (body === undefined) return response.end();
  response.setHeader("Content-Type", "application/json");
  return response.end(JSON.stringify(body));
}
