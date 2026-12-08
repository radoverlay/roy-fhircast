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
import type { StoredPairing } from "./keys.ts";
import type { Fetch } from "./loopback.ts";

/** What a session answer gives the client. `user` and `app` describe the Roy side. */
export type Session = {
  url: string;
  topic: string;
  token: string;
  user: User;
  app: App;
  protocolVersion: number;
};

/** The hub gave an answer that this client has no rule for. */
export class HubError extends Error {
  status: number;

  constructor(request: string, status: number) {
    super(`The hub answered ${status} to ${request}.`);
    this.status = status;
  }
}

/** What the client logs of an error. Its message may hold contents, so only the name goes out. */
export const errorName = (error: unknown) => (error instanceof Error ? error.name : undefined);

type Target = {
  request: Fetch;
  /** The hub's address, such as `http://127.0.0.1:44769`. */
  hub: string;
};

async function post(target: Target, path: string, body: unknown): Promise<Response> {
  return target.request(target.hub + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export type PairingRefusal = "pairing-denied" | "pairing-timed-out" | "no-shared-version";

/** Asks Roy for a pairing. The request stays open until the user decides at Roy's prompt. */
export async function pair(target: Target, client: App): Promise<StoredPairing | PairingRefusal> {
  const body: PairRequest = { client, protocolVersions: [PROTOCOL_VERSION] };
  const response = await post(target, PATHS.pair, body);
  if (response.status === 403) return "pairing-denied";
  if (response.status === 408) return "pairing-timed-out";
  if (response.status === 400) return "no-shared-version";
  if (!response.ok) throw new HubError("the pair request", response.status);
  const { pairingId, secret }: PairResponse = await response.json();
  return { pairingId, key: await importSecret(secret) };
}

export type SessionRefusal = "unknown-pairing" | "wrong-hub-proof" | "no-shared-version";

/**
 * Runs the session exchange under a pairing.
 * `origin` is the page's origin, as the browser sends it in the `Origin` header.
 */
export async function startSession(
  target: Target,
  { pairingId, key }: StoredPairing,
  user: User,
  origin: string,
): Promise<Session | SessionRefusal> {
  /** Undefined when the hub refuses the confirmation. */
  async function exchange(): Promise<Session | SessionRefusal | undefined> {
    const clientNonce = randomToken();
    const start: SessionRequest = { pairingId, clientNonce };
    const started = await post(target, PATHS.session, start);
    if (started.status === 401) return "unknown-pairing";
    if (!started.ok) throw new HubError("the session request", started.status);
    const { hubNonce, hubProof }: SessionResponse = await started.json();

    const parts = { clientNonce, hubNonce, origin };
    if (!(await verifyHubProof(key, parts, hubProof))) return "wrong-hub-proof";
    const confirm: SessionConfirmRequest = {
      pairingId,
      hubNonce,
      clientProof: await clientProof(key, parts),
      user,
    };
    const confirmed = await post(target, PATHS.sessionConfirm, confirm);
    if (confirmed.status === 401) return undefined;
    if (!confirmed.ok) throw new HubError("the session confirmation", confirmed.status);
    const answer: SessionConfirmResponse = await confirmed.json();
    if (answer.protocolVersion !== PROTOCOL_VERSION) return "no-shared-version";
    return {
      url: answer["hub.url"],
      topic: answer["hub.topic"],
      token: answer.access_token,
      user: answer.user,
      app: answer.app,
      protocolVersion: answer.protocolVersion,
    };
  }

  // A confirm that fails spends the nonce, so the exchange starts again, once.
  return (await exchange()) ?? (await exchange()) ?? "unknown-pairing";
}
