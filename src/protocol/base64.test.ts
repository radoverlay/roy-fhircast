import { expect, test } from "vitest";
import { base64ToBytes, base64UrlToBytes, bytesToBase64, bytesToBase64Url } from "./base64.ts";

const bytes = Uint8Array.of(0xfb, 0xff, 0xfe, 0x00, 0x41);

test("base64 round trips bytes", () => {
  expect(bytesToBase64(bytes)).toBe("+//+AEE=");
  expect(base64ToBytes("+//+AEE=")).toEqual(bytes);
});

test("base64url uses the url alphabet without padding", () => {
  expect(bytesToBase64Url(bytes)).toBe("-__-AEE");
  expect(base64UrlToBytes("-__-AEE")).toEqual(bytes);
  expect(base64UrlToBytes("-__-AEE=")).toEqual(bytes);
});

test("decoding rejects other input", () => {
  expect(() => base64ToBytes("not base64!")).toThrow("Invalid character");
});
