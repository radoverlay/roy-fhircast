// btoa and atob rather than Buffer, so the same code runs in the browser and in Node.

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Throws on input that is not base64. */
export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/** Base64url without padding. */
export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Throws on input that is not base64url. Padding is optional. */
export function base64UrlToBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  return base64ToBytes(base64Url.replaceAll("-", "+").replaceAll("_", "/"));
}
