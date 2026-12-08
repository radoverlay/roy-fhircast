import { WebSocket } from "ws";
import { type Bindings, fillPath, make, match } from "./match.ts";
import { createQueue, Divergence, sleep, type Waits, type Wire, within } from "./run.ts";

/** Parses a frame, and gives a frame that is not JSON as its text. */
export function parseData(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

/** What the runner holds for one subscriber. */
const connect = () => ({
  pending: undefined as Promise<Response> | undefined,
  socket: undefined as WebSocket | undefined,
  frames: createQueue<{ data: unknown }>(),
  closes: createQueue<true>(),
});

/**
 * Plays the subscriber's steps on the raw wire against a hub, and checks the hub's steps.
 * The hub must allow `bindings.origin`.
 */
export function playSubscriber(hub: { origin: string }, bindings: Bindings, waits: Waits): Wire {
  const connections = { first: connect(), second: connect() };
  let on = connections.first;

  /** Every frame so far must have been a step, on the socket that it arrived on. */
  function nothingLeft() {
    if (Object.values(connections).some(({ frames }) => frames.items.length)) {
      throw new Divergence("the hub sent a frame that the scenario does not have");
    }
  }

  return {
    use(connection) {
      on = connections[connection];
    },

    async request({ method, path, bearer, origin = bindings.origin, json, form }) {
      const body =
        form === undefined
          ? json !== undefined && JSON.stringify(make(json, bindings))
          : new URLSearchParams(
              Object.entries(Object(make(form, bindings))).map(([key, value]) => [
                key,
                String(value),
              ]),
            ).toString();
      on.pending = fetch(hub.origin + fillPath(path, bindings), {
        method,
        headers: {
          Origin: origin,
          ...(bearer !== undefined && {
            Authorization: `Bearer ${String(make(bearer, bindings))}`,
          }),
          ...(json !== undefined && { "Content-Type": "application/json" }),
          ...(form !== undefined && { "Content-Type": "application/x-www-form-urlencoded" }),
        },
        ...(body !== false && { body }),
      });
      // A request that fails shows at the step that expects its answer.
      on.pending.catch(() => {});
    },

    async response({ status, json }) {
      const response = await within(
        on.pending ?? Promise.reject(new Error()),
        waits.timeoutMs,
      ).catch(() => undefined);
      if (!response) throw new Divergence("the hub did not answer the request");
      if (response.status !== status) {
        throw new Divergence(
          `the hub answered ${response.status}, where the scenario has ${status}`,
        );
      }
      if (json === undefined) return;
      const problems = match(json, await response.json().catch(() => undefined), bindings);
      if (problems.length) throw new Divergence(`the hub's answer differs: ${problems.join("; ")}`);
    },

    async socketOpens(url) {
      if (on.frames.items.length) nothingLeft();
      // A page that opens a socket again has lost the one before, or was reloaded. The hub
      // must see the old socket gone first, as it would when a page goes away.
      if (on.socket && on.socket.readyState !== WebSocket.CLOSED) {
        const gone = on.closes;
        on.socket.close();
        await gone.take(waits.timeoutMs);
      }
      const [arriving, closing] = [createQueue<{ data: unknown }>(), createQueue<true>()];
      on.frames = arriving;
      on.closes = closing;
      on.socket = new WebSocket(String(make(url, bindings)), { origin: bindings.origin });
      on.socket.on("message", (data: Buffer) =>
        arriving.push({ data: parseData(data.toString()) }),
      );
      on.socket.on("close", () => closing.push(true));
      // A socket that the hub refuses shows at the step that expects a frame on it.
      on.socket.on("error", () => {});
    },

    async socketCloses() {
      if (!(await on.closes.take(waits.timeoutMs))) {
        throw new Divergence("the hub did not close the socket");
      }
    },

    async frame(actor, frame) {
      if (actor === "subscriber") return on.socket?.send(JSON.stringify(make(frame, bindings)));
      const arrived = await on.frames.take(waits.timeoutMs);
      if (!arrived) throw new Divergence("the hub sent no frame");
      const problems = match(frame, arrived.data, bindings);
      if (problems.length) throw new Divergence(`the hub's frame differs: ${problems.join("; ")}`);
      return undefined;
    },

    async finish() {
      await sleep(waits.quietMs);
      for (const { socket } of Object.values(connections)) socket?.close();
      nothingLeft();
    },
  };
}
