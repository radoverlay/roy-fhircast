import { afterEach, expect, test, vi } from "vitest";
import { type Fetch, loopbackFetch, loopbackPermission, Unreachable } from "./loopback.ts";

afterEach(() => vi.unstubAllGlobals());

const url = "http://127.0.0.1:44769/hub";

/** A fetch that records the options of each call, and answers as told. */
function fakeFetch(answer: (init: RequestInit) => Response) {
  const calls: RequestInit[] = [];
  const fetch: Fetch = async (_, init = {}) => {
    calls.push(init);
    return answer(init);
  };
  return { calls, fetch };
}

const refuse = () => {
  throw new TypeError("Failed to fetch");
};

test("the address space is passed only where the browser knows the option", async () => {
  const known = fakeFetch(() => new Response());
  await loopbackFetch(known.fetch, true)(url, { method: "POST" });
  expect(known.calls).toEqual([{ method: "POST", targetAddressSpace: "loopback" }]);

  const unknown = fakeFetch(() => new Response());
  await loopbackFetch(unknown.fetch, false)(url, { method: "POST" });
  expect(unknown.calls).toEqual([{ method: "POST" }]);

  const node = fakeFetch(() => new Response());
  await loopbackFetch(node.fetch)(url);
  expect(node.calls).toEqual([{}]);
});

test("a browser that rejects the option is asked again without it, and from then on", async () => {
  const { calls, fetch } = fakeFetch((init) =>
    "targetAddressSpace" in init ? refuse() : new Response(),
  );
  const request = loopbackFetch(fetch, true);
  expect((await request(url)).status).toBe(200);
  expect((await request(url)).status).toBe(200);
  expect(calls).toEqual([{ targetAddressSpace: "loopback" }, {}, {}]);
});

test("a request that gets no answer throws Unreachable", async () => {
  const offline = fakeFetch(refuse);
  await expect(loopbackFetch(offline.fetch, true)(url)).rejects.toThrow(Unreachable);
  expect(offline.calls).toHaveLength(2);

  let running = true;
  const { calls, fetch } = fakeFetch(() => (running ? new Response() : refuse()));
  const request = loopbackFetch(fetch, true);
  await request(url);
  running = false;
  await expect(request(url)).rejects.toThrow(Unreachable);
  expect(calls).toHaveLength(2);
});

test("any other failure is passed on as it is", async () => {
  const { fetch } = fakeFetch(() => {
    throw new RangeError("not a network failure");
  });
  await expect(loopbackFetch(fetch, true)(url)).rejects.toThrow(RangeError);
});

test("the permission is read from loopback-network alone", async () => {
  const query = vi.fn<(descriptor: { name: string }) => Promise<{ state: string }>>();
  query.mockResolvedValue({ state: "denied" });
  vi.stubGlobal("navigator", { permissions: { query } });
  expect(await loopbackPermission()).toBe("denied");
  expect(query.mock.calls).toEqual([[{ name: "loopback-network" }]]);
});

test("a browser that cannot say gives prompt", async () => {
  expect(await loopbackPermission()).toBe("prompt");
  vi.stubGlobal("navigator", { permissions: { query: refuse } });
  expect(await loopbackPermission()).toBe("prompt");
});

test("a page served from loopback needs no permission, whatever the browser reports", async () => {
  const query = vi.fn<() => Promise<{ state: string }>>();
  query.mockResolvedValue({ state: "prompt" });
  vi.stubGlobal("navigator", { permissions: { query } });
  expect(await loopbackPermission("localhost")).toBe("granted");
  expect(await loopbackPermission("127.0.0.1")).toBe("granted");
  expect(await loopbackPermission("worklist.example.org")).toBe("prompt");
  vi.stubGlobal("location", { hostname: "localhost" });
  expect(await loopbackPermission()).toBe("granted");
  expect(query).toHaveBeenCalledTimes(1);
});
