import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { GameId, UserId } from "@chess-agent/shared-types";
import { ApiHttpError, requireInteger, requireRecord, requireUser, type Authenticator } from "./http.js";
import type { ProductWorkflows } from "./workflows.js";

type Seek =
  | { readonly id: string; readonly status: "waiting" | "expired" | "failed" }
  | { readonly id: string; readonly status: "matched"; readonly gameId: GameId };

interface ActiveSeek {
  readonly controller: AbortController;
  current: Seek;
  timer?: ReturnType<typeof setTimeout>;
}

export function registerSeeks(app: FastifyInstance, authenticate: Authenticator, workflows: ProductWorkflows): void {
  const seeks = new Map<UserId, ActiveSeek>();

  function renew(owner: UserId, seek: ActiveSeek): void {
    clearTimeout(seek.timer);
    seek.timer = setTimeout(() => {
      seek.controller.abort();
      if (seeks.get(owner) === seek) seeks.delete(owner);
    }, 15_000).unref();
  }

  app.post("/v1/seeks", async (request, reply) => {
    const owner = await requireUser(request, authenticate);
    const platform = workflows.platform(owner);
    if (platform.seekGame === undefined) throw new ApiHttpError(503, "NOT_CONFIGURED", "Lichess matchmaking is not configured");
    const body = requireRecord(request.body);
    const minutes = requireInteger(body.minutes, "minutes", 1, 180);
    const increment = requireInteger(body.increment, "increment", 0, 180);
    if (typeof body.rated !== "boolean" || 60 * minutes + 40 * increment < 480) {
      throw new ApiHttpError(400, "BAD_REQUEST", "Choose a rapid or classical time control");
    }
    const previous = seeks.get(owner);
    if (previous?.current.status === "waiting") {
      renew(owner, previous);
      return reply.code(202).send(previous.current);
    }
    clearTimeout(previous?.timer);

    const id = randomUUID();
    const seek: ActiveSeek = { controller: new AbortController(), current: { id, status: "waiting" } };
    seeks.set(owner, seek);
    renew(owner, seek);
    void platform.seekGame({ minutes, increment, rated: body.rated }, seek.controller.signal).then((gameId) => {
      if (seek.controller.signal.aborted) return;
      seek.current = gameId === undefined ? { id, status: "expired" } : { id, status: "matched", gameId };
    }, () => {
      if (!seek.controller.signal.aborted) seek.current = { id, status: "failed" };
    });
    return reply.code(202).send(seek.current);
  });

  app.get<{ Params: { id: string } }>("/v1/seeks/:id", async (request) => {
    const owner = await requireUser(request, authenticate);
    const seek = seeks.get(owner);
    if (seek?.current.id !== request.params.id) throw new ApiHttpError(404, "NOT_FOUND", "This matchmaking request has expired");
    if (seek.current.status === "waiting") renew(owner, seek);
    return seek.current;
  });

  app.post<{ Params: { id: string } }>("/v1/seeks/:id/cancel", async (request) => {
    const owner = await requireUser(request, authenticate);
    const seek = seeks.get(owner);
    if (seek?.current.id === request.params.id) {
      clearTimeout(seek.timer);
      seek.controller.abort();
      seeks.delete(owner);
      return seek.current.status === "matched" ? seek.current : { status: "cancelled" };
    }
    return { status: "cancelled" };
  });

  app.addHook("onClose", async () => {
    for (const seek of seeks.values()) {
      clearTimeout(seek.timer);
      seek.controller.abort();
    }
    seeks.clear();
  });
}
