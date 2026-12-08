import { createHmac } from "node:crypto";
import { expect, test } from "vitest";
import { base64UrlToBytes, bytesToBase64Url } from "./base64.ts";
import {
  clientProof,
  hubProof,
  importSecret,
  randomToken,
  verifyClientProof,
  verifyHubProof,
} from "./proof.ts";

const secret = bytesToBase64Url(Uint8Array.from({ length: 32 }, (_, index) => index));
const parts = {
  clientNonce: bytesToBase64Url(new Uint8Array(32).fill(0xc1)),
  hubNonce: bytesToBase64Url(new Uint8Array(32).fill(0xb2)),
  origin: "https://subscriber.example.org",
};

function expected(side: string) {
  return createHmac("sha256", base64UrlToBytes(secret))
    .update(`${side}\n${parts.clientNonce}\n${parts.hubNonce}\n${parts.origin}`)
    .digest("base64url");
}

test("proofs match vectors computed with node:crypto", async () => {
  const key = await importSecret(secret);
  expect(await hubProof(key, parts)).toBe(expected("hub"));
  expect(await clientProof(key, parts)).toBe(expected("client"));
});

test("verification accepts only the matching proof", async () => {
  const key = await importSecret(secret);
  expect(await verifyHubProof(key, parts, expected("hub"))).toBe(true);
  expect(await verifyClientProof(key, parts, expected("client"))).toBe(true);
  expect(await verifyHubProof(key, parts, expected("client"))).toBe(false);
  expect(
    await verifyHubProof(key, { ...parts, origin: "https://other.example.org" }, expected("hub")),
  ).toBe(false);
  expect(await verifyClientProof(key, parts, "not base64url!")).toBe(false);
});

test("the imported key cannot be exported", async () => {
  const key = await importSecret(secret);
  expect(key.extractable).toBe(false);
});

test("random tokens are 32 bytes and differ", () => {
  expect(base64UrlToBytes(randomToken())).toHaveLength(32);
  expect(randomToken()).not.toBe(randomToken());
});
