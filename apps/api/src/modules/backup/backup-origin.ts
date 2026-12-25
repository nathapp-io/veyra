import { CommonExceptionCode, JsonResponse } from "@nathapp/nestjs-common";

/**
 * The two loopback backup routes. A request that carries an Origin header
 * never reaches either: the studio origin may neither download nor replace an
 * installation, and no other route of the API is guarded this way.
 */
const BACKUP_ROUTE_PATHS: readonly string[] = ["/backup", "/restore"];

/** The 403 body the application filter writes, reused by the early refusal. */
const ORIGIN_REFUSAL = JsonResponse.Error(CommonExceptionCode.FORBIDDEN, "Forbidden");

/** The request fields the early refusal reads. */
export interface OriginRequest {
  headers: { origin?: string | string[] };
  routeOptions?: { url?: string };
}

/** The reply surface the early refusal answers with. */
export interface OriginReply {
  code(statusCode: number): { send(payload: unknown): unknown };
}

/** The one hook surface of the instance the early refusal is installed on. */
export interface OriginHookInstance {
  addHook(
    name: "onRequest",
    hook: (request: OriginRequest, reply: OriginReply) => Promise<unknown>,
  ): unknown;
}

/**
 * Refuses a request that carries an Origin header on the two backup routes
 * before Fastify parses the content type or the body. A check inside the route
 * handlers would run too late: an unregistered media type answers 415 and a
 * malformed JSON body answers 400 before any handler is reached, so the Origin
 * header has to be refused on the way in. The hook is async and returns the
 * reply, which is how a Fastify hook answers without calling `done`.
 */
export function refuseBackupOrigin(instance: OriginHookInstance): void {
  instance.addHook("onRequest", async (request, reply) => {
    if (request.headers.origin === undefined) return undefined;
    if (!isBackupRoute(request.routeOptions?.url)) return undefined;
    return reply.code(403).send(ORIGIN_REFUSAL);
  });
}

/** Whether a routed path is one of the two loopback backup routes. */
function isBackupRoute(route: string | undefined): boolean {
  if (route === undefined) return false;
  return BACKUP_ROUTE_PATHS.some((path) => route === path || route.endsWith(path));
}
