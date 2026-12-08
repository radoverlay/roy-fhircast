import { base64UrlToBytes, bytesToBase64Url } from "./base64.ts";

export type ProofParts = {
  clientNonce: string;
  hubNonce: string;
  /** The serialized origin, exactly as the browser sends it in the `Origin` header. */
  origin: string;
};

type Side = "hub" | "client";

const HMAC = { name: "HMAC", hash: "SHA-256" } as const;

/** Imports a pairing secret as a non-extractable key. */
export function importSecret(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", base64UrlToBytes(secret), HMAC, false, ["sign", "verify"]);
}

/** 32 random bytes as base64url, for a nonce or a pairing secret. */
export function randomToken(): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function proofInput(side: Side, { clientNonce, hubNonce, origin }: ProofParts) {
  return new TextEncoder().encode([side, clientNonce, hubNonce, origin].join("\n"));
}

async function proof(side: Side, key: CryptoKey, parts: ProofParts): Promise<string> {
  const signature = await crypto.subtle.sign(HMAC, key, proofInput(side, parts));
  return bytesToBase64Url(new Uint8Array(signature));
}

// crypto.subtle.verify compares in constant time.
async function verify(side: Side, key: CryptoKey, parts: ProofParts, candidate: string) {
  let signature;
  try {
    signature = base64UrlToBytes(candidate);
  } catch {
    return false;
  }
  return crypto.subtle.verify(HMAC, key, signature, proofInput(side, parts));
}

export const hubProof = (key: CryptoKey, parts: ProofParts) => proof("hub", key, parts);
export const clientProof = (key: CryptoKey, parts: ProofParts) => proof("client", key, parts);

export const verifyHubProof = (key: CryptoKey, parts: ProofParts, candidate: string) =>
  verify("hub", key, parts, candidate);
export const verifyClientProof = (key: CryptoKey, parts: ProofParts, candidate: string) =>
  verify("client", key, parts, candidate);
