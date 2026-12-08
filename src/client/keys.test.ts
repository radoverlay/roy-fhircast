import { expect, test } from "vitest";
import { importSecret, randomToken } from "../protocol/proof.ts";
import { indexedDbKeyStore, type KeyStore, memoryKeyStore } from "./keys.ts";

type Records = Map<unknown, unknown>;

/** A request that has its result, and tells its listeners once they are attached. */
function request<T>(result: () => T, events = ["success"], schedule = queueMicrotask) {
  const target: EventTarget & { result?: T } = new EventTarget();
  schedule(() => {
    target.result = result();
    for (const event of events) target.dispatchEvent(new Event(event));
  });
  return target;
}

function connection(stores: Map<string, Records>) {
  return {
    createObjectStore: (name: string) => void stores.set(name, new Map()),
    close() {},
    transaction(name: string, mode: IDBTransactionMode) {
      const records = stores.get(name);
      if (!records) throw new Error(`There is no object store ${name}.`);
      const write = <T>(change: () => T) => {
        if (mode !== "readwrite") throw new Error("The transaction is read-only.");
        return request(change);
      };
      const store = {
        get: (key: unknown) => request(() => records.get(key)),
        put: (value: unknown, key: unknown) => write(() => void records.set(key, value)),
        delete: (key: unknown) => write(() => void records.delete(key)),
      };
      return Object.assign(
        request(() => {}, ["complete"], setImmediate),
        { objectStore: () => store },
      );
    },
  };
}

/**
 * The few parts of IndexedDB that the store calls, since Node has none.
 * It checks how the store uses the interface, not how a browser keeps a key.
 */
function fakeIndexedDb() {
  const databases = new Map<string, Map<string, Records>>();
  const factory = {
    open(name: string) {
      const stores = databases.get(name) ?? new Map<string, Records>();
      const events = databases.has(name) ? ["success"] : ["upgradeneeded", "success"];
      databases.set(name, stores);
      return request(() => connection(stores), events);
    },
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a fake of a browser interface
  return factory as unknown as IDBFactory;
}

const hub = "http://127.0.0.1:44769";

const pairing = async (pairingId: string) => ({
  pairingId,
  key: await importSecret(randomToken()),
});

test.each<[string, () => KeyStore]>([
  ["memory", memoryKeyStore],
  ["IndexedDB", () => indexedDbKeyStore("test", fakeIndexedDb())],
])("the %s store keeps one pairing for each hub address", async (_, create) => {
  const store = create();
  expect(await store.get(hub)).toBeUndefined();
  const first = await pairing("pairing-1");
  await store.set(hub, first);
  expect(await store.get(hub)).toBe(first);

  const second = await pairing("pairing-2");
  await store.set(hub, second);
  await store.set("http://127.0.0.1:50000", first);
  expect(await store.get(hub)).toBe(second);

  await store.delete(hub);
  expect(await store.get(hub)).toBeUndefined();
  expect(await store.get("http://127.0.0.1:50000")).toBe(first);
});

test("the IndexedDB store finds a pairing again in a later page", async () => {
  const factory = fakeIndexedDb();
  const stored = await pairing("pairing-1");
  await indexedDbKeyStore("test", factory).set(hub, stored);
  expect(await indexedDbKeyStore("test", factory).get(hub)).toBe(stored);
  expect(await indexedDbKeyStore("other", factory).get(hub)).toBeUndefined();
});

test("a stored key cannot be exported", async () => {
  const { key } = await pairing("pairing-1");
  expect(key.extractable).toBe(false);
  await expect(crypto.subtle.exportKey("raw", key)).rejects.toThrow("extractable");
});
