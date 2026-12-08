// Helpers for tests that speak raw HTTP and WebSocket to a hub, as a subscriber would.

import { PATHS, PROTOCOL_VERSION } from "../protocol/constants.ts";
import type {
  App,
  PairRequest,
  PairResponse,
  SessionConfirmRequest,
  SessionConfirmResponse,
  SessionRequest,
  SessionResponse,
  User,
} from "../protocol/messages.ts";
import { clientProof, importSecret, randomToken, verifyHubProof } from "../protocol/proof.ts";

/** The origin that requests carry unless a test names another. */
export const ORIGIN = "http://localhost:5173";

type RequestOptions = Omit<RequestInit, "body" | "headers"> & {
  origin?: string;
  token?: string;
  /** Sent as a JSON body. */
  json?: unknown;
  /** Sent as a form-encoded body. */
  form?: Record<string, string>;
  headers?: Record<string, string>;
};

type Target = { origin: string };

type PairOptions = { origin?: string; client?: App };

/** A request to the hub with an `Origin` header, as a browser would send it. */
export function request(
  hub: Target,
  path: string,
  { origin = ORIGIN, token, json, form, headers, ...init }: RequestOptions = {},
): Promise<Response> {
  const body = json === undefined ? form && new URLSearchParams(form) : JSON.stringify(json);
  return fetch(new URL(path, hub.origin), {
    method: body === undefined ? "GET" : "POST",
    ...init,
    headers: {
      Origin: origin,
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(json !== undefined && { "Content-Type": "application/json" }),
      ...headers,
    },
    body,
  });
}

/** The JSON body of a response, which must be a success. */
export async function answer<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`${response.url} answered ${response.status}.`);
  return response.json();
}

type PairingKey = Pick<PairResponse, "pairingId" | "secret">;

type SessionOptions = { origin?: string; user?: User };

export async function pair(
  hub: Target,
  { origin, client = { name: "Example Worklist", version: "1.0.0" } }: PairOptions = {},
): Promise<PairResponse> {
  const response = await request(hub, PATHS.pair, {
    origin,
    json: { client, protocolVersions: [PROTOCOL_VERSION] } satisfies PairRequest,
  });
  return answer(response);
}

/** Runs the session exchange, checking the hub's proof as the client would. */
export async function startSession(
  hub: Target,
  { pairingId, secret }: PairingKey,
  {
    origin = ORIGIN,
    user = { name: "Kim Example", email: "kim@example.org" },
  }: SessionOptions = {},
): Promise<SessionConfirmResponse> {
  const clientNonce = randomToken();
  const started = await request(hub, PATHS.session, {
    origin,
    json: { pairingId, clientNonce } satisfies SessionRequest,
  });
  const { hubNonce, hubProof } = await answer<SessionResponse>(started);

  const key = await importSecret(secret);
  const parts = { clientNonce, hubNonce, origin };
  if (!(await verifyHubProof(key, parts, hubProof))) throw new Error("The hub proof is wrong.");
  const confirmed = await request(hub, PATHS.sessionConfirm, {
    origin,
    json: {
      pairingId,
      hubNonce,
      clientProof: await clientProof(key, parts),
      user,
    } satisfies SessionConfirmRequest,
  });
  return answer(confirmed);
}
