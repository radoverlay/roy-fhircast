import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { App } from "../protocol/messages.ts";
import { randomToken } from "../protocol/proof.ts";

export type Pairing = {
  pairingId: string;
  /** 32 random bytes as base64url. */
  secret: string;
  /** The website the user approved. */
  origin: string;
  client: App;
};

export type PairingStore = ReturnType<typeof createPairingStore>;

/** Pairings live in memory, and in a JSON file when a path is given. */
export function createPairingStore(file?: string) {
  const stored: Pairing[] = file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  const pairings = new Map(stored.map((pairing) => [pairing.pairingId, pairing]));

  function save() {
    if (!file) return;
    // Written beside the file and renamed over it, so that a crash leaves the old file whole.
    // The file holds secrets, so only its owner may read it.
    const partial = `${file}.partial`;
    writeFileSync(partial, `${JSON.stringify([...pairings.values()], null, 2)}\n`, {
      mode: 0o600,
    });
    renameSync(partial, file);
  }

  return {
    add(origin: string, client: App): Pairing {
      const pairing = { pairingId: crypto.randomUUID(), secret: randomToken(), origin, client };
      pairings.set(pairing.pairingId, pairing);
      save();
      return pairing;
    },
    get: (pairingId: string) => pairings.get(pairingId),
    /** Forgets one pairing, or all of them. */
    forget(pairingId?: string) {
      if (pairingId === undefined) pairings.clear();
      else pairings.delete(pairingId);
      save();
    },
  };
}
