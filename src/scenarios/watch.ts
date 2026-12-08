import type { Hub } from "../hub/hub.ts";
import type { WireMessage } from "../hub/types.ts";
import { type Bindings, fillPath, match } from "./match.ts";
import { parseData } from "./play.ts";
import { createQueue, Divergence, sleep, type Waits, type Wire, within } from "./run.ts";
import type { RequestSpec } from "./types.ts";

type Request = Extract<WireMessage, { kind: "request" }>;

/** The differences between a request that the hub received and the one a step has. */
function differences(spec: RequestSpec, request: Request, bindings: Bindings): string[] {
  const { method, bearer, json, form } = spec;
  const path = fillPath(spec.path, bindings);
  if (request.method !== method || request.path !== path) return [`it is not ${method} ${path}`];
  const pattern = {
    ...(bearer !== undefined && { bearer }),
    ...(json !== undefined && { json }),
    ...(form !== undefined && { form }),
  };
  const actual = {
    bearer: request.token,
    json: parseData(request.body),
    form: Object.fromEntries(new URLSearchParams(request.body)),
  };
  return match(pattern, actual, bindings);
}

/**
 * Watches a subscriber at the stand-in hub, and checks every step against what crossed the wire.
 * The subscriber is the client in a test, or a developer's page.
 */
export function watchSubscriber(
  hub: Pick<Hub, "tap" | "observe">,
  bindings: Bindings,
  waits: Waits,
) {
  const requests = createQueue<Request>();
  const frames = {
    hub: createQueue<{ data: unknown }>(),
    subscriber: createQueue<{ data: unknown }>(),
  };
  const sockets = { opened: createQueue<string>(), closed: createQueue<true>() };
  let answering: Request | undefined;

  const stops = [
    hub.tap((message) => {
      if (message.kind === "request") requests.push(message);
      else if (message.kind === "socket") sockets.opened.push(message.url);
      else frames[message.from].push({ data: parseData(message.data) });
    }),
    hub.observe(({ type }) => {
      if (type === "disconnect") sockets.closed.push(true);
    }),
  ];

  return {
    async request(spec, lenient) {
      const request = await requests.take(waits.patienceMs);
      const line = `${spec.method} ${spec.path}`;
      if (!request) throw new Divergence(`the subscriber did not send ${line}`);
      bindings.origin = request.origin;
      const problems = differences(spec, request, bindings);
      if (problems.length === 0) {
        answering = request;
        return undefined;
      }
      // A subscriber may read from the hub at any time, so a GET beside the scenario is let by.
      if (lenient || request.method === "GET") return this.request(spec, lenient);
      throw new Divergence(
        `the subscriber sent ${request.method} ${request.path}, where the scenario has ${line}: ${problems.join("; ")}`,
      );
    },

    async response({ status, json }) {
      const reply = answering && (await within(answering.reply, waits.timeoutMs));
      if (!reply) throw new Divergence("the hub did not answer the request");
      if (reply.status !== status) {
        throw new Divergence(`the hub answered ${reply.status}, where the scenario has ${status}`);
      }
      if (json === undefined) return;
      const problems = match(json, JSON.parse(JSON.stringify(reply.body ?? null)), bindings);
      if (problems.length) throw new Divergence(`the hub's answer differs: ${problems.join("; ")}`);
    },

    async socketOpens(url, lenient) {
      const opened = await sockets.opened.take(waits.patienceMs);
      if (opened === undefined) throw new Divergence("the subscriber did not open the socket");
      if (!lenient && match(url, opened, bindings).length) {
        throw new Divergence("the subscriber opened the socket at another address");
      }
    },

    async socketCloses() {
      if (!(await sockets.closed.take(waits.timeoutMs))) {
        throw new Divergence("the socket did not close");
      }
    },

    async frame(actor, frame, lenient) {
      const sent = await frames[actor].take(actor === "hub" ? waits.timeoutMs : waits.patienceMs);
      if (!sent) throw new Divergence(`the ${actor} did not send the frame`);
      const problems = match(frame, sent.data, bindings);
      if (problems.length === 0) return undefined;
      if (lenient) return this.frame(actor, frame, lenient);
      throw new Divergence(`the ${actor}'s frame differs: ${problems.join("; ")}`);
    },

    async finish() {
      await sleep(waits.quietMs);
      const extra = requests.items.find(({ method }) => method !== "GET");
      if (extra) {
        throw new Divergence(
          `the subscriber sent ${extra.method} ${extra.path}, which the scenario does not have`,
        );
      }
      for (const actor of ["subscriber", "hub"] as const) {
        if (frames[actor].items.length) {
          throw new Divergence(`the ${actor} sent a frame that the scenario does not have`);
        }
      }
    },

    /** Stops watching. */
    stop() {
      for (const stop of stops) stop();
    },
  } satisfies Wire & { stop(): void };
}
