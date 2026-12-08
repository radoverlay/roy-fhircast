/**
 * A map whose entries last a fixed time, and which keeps a bounded number of them.
 * Past the bound the oldest entry goes, so a page that asks in a loop cannot grow the hub.
 */
export function createExpiring<V>(lifetimeMs: number, limit = 1000) {
  // In order of age, since every entry lasts equally long.
  const entries = new Map<string, { value: V; expires: number }>();

  function prune() {
    const now = Date.now();
    for (const [key, { expires }] of entries) {
      if (expires > now && entries.size <= limit) return;
      entries.delete(key);
    }
  }

  return {
    set(key: string, value: V) {
      entries.delete(key);
      entries.set(key, { value, expires: Date.now() + lifetimeMs });
      prune();
    },
    get(key: string): V | undefined {
      prune();
      return entries.get(key)?.value;
    },
    /** Gives the entry and removes it, so that it works once. */
    take(key: string): V | undefined {
      const value = this.get(key);
      entries.delete(key);
      return value;
    },
    /** Removes the entries that fit, or all of them. */
    clear(fits: (value: V) => boolean = () => true) {
      for (const [key, { value }] of entries) if (fits(value)) entries.delete(key);
    },
    get size() {
      return entries.size;
    },
  };
}
