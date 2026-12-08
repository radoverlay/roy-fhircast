// The slice of node:crypto that tests use, since @types/node is not a dependency.
declare module "node:crypto" {
  export function createHmac(
    algorithm: string,
    key: Uint8Array,
  ): {
    update(data: string): { digest(encoding: "base64url"): string };
  };
}
