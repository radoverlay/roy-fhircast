import { PROTOCOL_VERSION } from "../protocol/constants.ts";
import type { App, SessionConfirmResponse, User } from "../protocol/messages.ts";
import { isApp, isObject, isUser } from "../protocol/parse.ts";
import { hubProof, importSecret, randomToken, verifyClientProof } from "../protocol/proof.ts";
import { createExpiring } from "./expiring.ts";
import type { Reply } from "./http.ts";
import type { PairingStore } from "./pairings.ts";

/** `signal` aborts when nobody decided in time, and the prompt can go. */
export type PairingRequest = { origin: string; client: App; signal: AbortSignal };

/** A callback stands for the prompt that names the website, and resolves to the user's decision. */
export type PairingPolicy =
  | "approve"
  | "deny"
  | "timeout"
  | ((request: PairingRequest) => boolean | Promise<boolean>);

/** What a bearer token stands for. */
export type Session = { pairingId: string; origin: string; client: App; user: User };

type Options = {
  pairings: PairingStore;
  policy: PairingPolicy;
  pairingTimeoutMs: number;
  tokenLifetimeSeconds: number;
  /** How long a hub nonce waits for its confirmation. */
  pendingLifetimeMs: number;
  /** The part of the session answer that describes the hub and Roy. */
  describe: () => Pick<SessionConfirmResponse, "hub.url" | "hub.topic" | "user" | "app">;
};

/** The token of an `Authorization` header. */
export const bearerOf = (header: string | undefined) => header?.match(/^Bearer (.+)$/)?.[1];

/** A nonce as the spec has it: 32 bytes as base64url without padding. */
const NONCE = /^[A-Za-z0-9_-]{43}$/;

/** Pairing, the session exchange and the bearer tokens it issues. */
export function createSessions(options: Options) {
  const { pairings, tokenLifetimeSeconds } = options;
  const nonces = createExpiring<{ pairingId: string; clientNonce: string }>(
    options.pendingLifetimeMs,
  );
  const tokens = createExpiring<Session>(tokenLifetimeSeconds * 1000);
  let wrongHubProof = false;
  /** Ends the time for a decision by hand, for the pairing requests that wait at that moment. */
  let expiry = new AbortController();

  /** Undefined when nobody decides in time. */
  function decide(request: Omit<PairingRequest, "signal">): Promise<boolean | undefined> {
    const { policy } = options;
    if (policy === "approve" || policy === "deny") return Promise.resolve(policy === "approve");
    // An abort timer does not keep the process alive, so none is left to clear.
    const signal = AbortSignal.any([AbortSignal.timeout(options.pairingTimeoutMs), expiry.signal]);
    const timeout = new Promise<undefined>((resolve) => {
      signal.addEventListener("abort", () => resolve(undefined));
    });
    return policy === "timeout" ? timeout : Promise.race([policy({ ...request, signal }), timeout]);
  }

  // A pairing belongs to the origin the user approved.
  function pairingFor(pairingId: string, origin: string) {
    const pairing = pairings.get(pairingId);
    return pairing?.origin === origin ? pairing : undefined;
  }

  return {
    async pair(origin: string, body: unknown): Promise<Reply> {
      if (
        !isObject(body) ||
        !isApp(body.client) ||
        !Array.isArray(body.protocolVersions) ||
        !body.protocolVersions.includes(PROTOCOL_VERSION)
      ) {
        return { status: 400 };
      }
      const approved = await decide({ origin, client: body.client });
      if (!approved) return { status: approved === undefined ? 408 : 403 };
      const { pairingId, secret } = pairings.add(origin, body.client);
      return { status: 200, body: { pairingId, secret } };
    },

    async start(origin: string, body: unknown): Promise<Reply> {
      if (
        !isObject(body) ||
        typeof body.pairingId !== "string" ||
        typeof body.clientNonce !== "string" ||
        // A nonce of another shape could hold the separator of the proof input.
        !NONCE.test(body.clientNonce)
      ) {
        return { status: 400 };
      }
      const { pairingId, clientNonce } = body;
      const pairing = pairingFor(pairingId, origin);
      if (!pairing) return { status: 401 };
      const hubNonce = randomToken();
      nonces.set(hubNonce, { pairingId, clientNonce });
      const key = await importSecret(pairing.secret);
      const proof = wrongHubProof
        ? randomToken()
        : await hubProof(key, { clientNonce, hubNonce, origin });
      return { status: 200, body: { hubNonce, hubProof: proof } };
    },

    async confirm(origin: string, body: unknown): Promise<Reply> {
      if (
        !isObject(body) ||
        typeof body.pairingId !== "string" ||
        typeof body.hubNonce !== "string" ||
        typeof body.clientProof !== "string" ||
        !isUser(body.user)
      ) {
        return { status: 400 };
      }
      const { pairingId, hubNonce, clientProof, user } = body;
      // A nonce works once, whether or not the proof verifies.
      const nonce = nonces.take(hubNonce);
      const pairing = pairingFor(pairingId, origin);
      if (!pairing || nonce?.pairingId !== pairingId) return { status: 401 };
      const key = await importSecret(pairing.secret);
      const parts = { clientNonce: nonce.clientNonce, hubNonce, origin };
      if (!(await verifyClientProof(key, parts, clientProof))) return { status: 401 };

      const token = randomToken();
      tokens.set(token, {
        pairingId,
        origin,
        client: pairing.client,
        user: { name: user.name, email: user.email },
      });
      const answer: SessionConfirmResponse = {
        ...options.describe(),
        access_token: token,
        expires_in: tokenLifetimeSeconds,
        protocolVersion: PROTOCOL_VERSION,
      };
      return { status: 200, body: answer };
    },

    /**
     * The session of a request's `Authorization` header, when its token is valid.
     * A token works only from the origin that obtained it.
     */
    authorize(header: string | undefined, origin: string): Session | undefined {
      const session = tokens.get(bearerOf(header) ?? "");
      return session?.origin === origin ? session : undefined;
    },

    /** Forgets one pairing, or all of them, with the tokens issued under it. */
    forget(pairingId?: string) {
      pairings.forget(pairingId);
      tokens.clear((session) => pairingId === undefined || session.pairingId === pairingId);
    },

    /** The time for a decision ends now for every pairing request that waits for one. */
    expirePairingRequests() {
      expiry.abort();
      expiry = new AbortController();
    },

    /** Drops every token and every nonce not yet confirmed. */
    reset() {
      tokens.clear();
      nonces.clear();
    },

    /** While set, the session answer carries a proof that does not verify. */
    setWrongHubProof(on: boolean) {
      wrongHubProof = on;
    },
  };
}
