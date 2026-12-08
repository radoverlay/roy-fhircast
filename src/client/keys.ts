/** A pairing as the client keeps it. The secret is a key that cannot be exported. */
export type StoredPairing = { pairingId: string; key: CryptoKey };

/** Where the client keeps its pairing, by the hub address it belongs to. */
export type KeyStore = {
  get(hub: string): Promise<StoredPairing | undefined>;
  set(hub: string, pairing: StoredPairing): Promise<void>;
  delete(hub: string): Promise<void>;
};

/** A store that lasts as long as the page, for tests. */
export function memoryKeyStore(): KeyStore {
  const pairings = new Map<string, StoredPairing>();
  return {
    get: async (hub) => pairings.get(hub),
    set: async (hub, pairing) => void pairings.set(hub, pairing),
    delete: async (hub) => void pairings.delete(hub),
  };
}

const OBJECT_STORE = "pairings";

/**
 * The default store. IndexedDB keeps the key as an object, so its bytes never reach the page,
 * and it belongs to the page's origin, as a pairing does.
 */
export function indexedDbKeyStore(
  databaseName = "roy-fhircast",
  factory: IDBFactory = indexedDB,
): KeyStore {
  function run<T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const opening = factory.open(databaseName, 1);
      opening.addEventListener("upgradeneeded", () =>
        opening.result.createObjectStore(OBJECT_STORE),
      );
      opening.addEventListener("error", () => reject(opening.error));
      opening.addEventListener("success", () => {
        const database = opening.result;
        const transaction = database.transaction(OBJECT_STORE, mode);
        const request = action(transaction.objectStore(OBJECT_STORE));
        transaction.addEventListener("complete", () => resolve(request.result));
        transaction.addEventListener("abort", () => reject(transaction.error));
        // The connection closes once the transaction is done.
        database.close();
      });
    });
  }

  return {
    get: (hub) => run<StoredPairing | undefined>("readonly", (store) => store.get(hub)),
    async set(hub, pairing) {
      await run("readwrite", (store) => store.put(pairing, hub));
    },
    delete: (hub) => run("readwrite", (store) => store.delete(hub)),
  };
}
