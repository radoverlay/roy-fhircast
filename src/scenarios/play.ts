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

/**
 * Plays the subscriber's steps on the raw wire against a hub, and checks the hub's steps.
 * The hub must allow `bindings.origin`.
 */
export function playSubscriber(hub: { origin: string }, bindings: Bindings, waits: Waits): Wire {
  let pending: Promise<Response> | undefined;
  let socket: WebSocket | undefined;
  let frames = createQueue<{ data: unknown }>();
  let closes = createQueue<true>();

  /** Every frame so far must have been a step, on the socket that it arrived on. */
  function nothingLeft() {
    if (frames.items.length) {
      throw new Divergence("the hub sent a frame that the scenario does not have");
    }
  }

  return {
    async request({ method, path, bearer, json, form }) {
      const body =
        form === undefined
          ? json !== undefined && JSON.stringify(make(json, bindings))
          : new URLSearchParams(
              Object.entries(Object(make(form, bindings))).map(([key, value]) => [
                key,
                String(value),
              ]),
            ).toString();
      pending = fetch(hub.origin + fillPath(path, bindings), {
        method,
        headers: {
          Origin: bindings.origin,
          ...(bearer !== undefined && {
            Authorization: `Bearer ${String(make(bearer, bindings))}`,
          }),
          ...(json !== undefined && { "Content-Type": "application/json" }),
          ...(form !== undefined && { "Content-Type": "application/x-www-form-urlencoded" }),
        },
        ...(body !== false && { body }),
      });
      // A request that fails shows at the step that expects its answer.
      pending.catch(() => {});
    },

    async response({ status, json }) {
      const response = await within(pending ?? Promise.reject(new Error()), waits.timeoutMs).catch(
        () => undefined,
      );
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
      nothingLeft();
      // A page that opens a socket again has lost the one before, or was reloaded.
      socket?.close();
      frames = createQueue();
      closes = createQueue();
      const [arriving, closing] = [frames, closes];
      socket = new WebSocket(String(make(url, bindings)), { origin: bindings.origin });
      socket.on("message", (data: Buffer) => arriving.push({ data: parseData(data.toString()) }));
      socket.on("close", () => closing.push(true));
      // A socket that the hub refuses shows at the step that expects a frame on it.
      socket.on("error", () => {});
    },

    async socketCloses() {
      if (!(await closes.take(waits.timeoutMs))) {
        throw new Divergence("the hub did not close the socket");
      }
    },

    async frame(actor, frame) {
      if (actor === "subscriber") return socket?.send(JSON.stringify(make(frame, bindings)));
      const arrived = await frames.take(waits.timeoutMs);
      if (!arrived) throw new Divergence("the hub sent no frame");
      const problems = match(frame, arrived.data, bindings);
      if (problems.length) throw new Divergence(`the hub's frame differs: ${problems.join("; ")}`);
      return undefined;
    },

    async finish() {
      await sleep(waits.quietMs);
      socket?.close();
      nothingLeft();
    },
  };
}
