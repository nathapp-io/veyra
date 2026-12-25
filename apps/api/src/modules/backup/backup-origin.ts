import { CommonExceptionCode, JsonResponse } from "@nathapp/nestjs-common";
import { isBackupMediaType } from "./backup-media-type";

/**
 * The two loopback backup routes. A request that carries an Origin header
 * never reaches either: the studio origin may neither download nor replace an
 * installation, and no other route of the API is guarded this way.
 */
const BACKUP_ROUTE_PATHS: readonly string[] = ["/backup", "/restore"];

/** The one route that takes a body, and the only one with a media type. */
const RESTORE_ROUTE_PATH = "/restore";

/** The 403 body the application filter writes, reused by the early refusal. */
const ORIGIN_REFUSAL = JsonResponse.Error(CommonExceptionCode.FORBIDDEN, "Forbidden");

/** The 415 body the application filter writes for an unsupported media type. */
const MEDIA_TYPE_REFUSAL = JsonResponse.Error(
  CommonExceptionCode.UNKNOWN_ERROR,
  "Unsupported Media Type",
);

/** The request fields the early refusals read. */
export interface OriginRequest {
  method?: string;
  headers: {
    origin?: string | string[];
    "sec-fetch-site"?: string | string[];
    "content-type"?: string | string[];
  };
  routeOptions?: { url?: string };
}

/** The reply surface the early refusals answer with. */
export interface OriginReply {
  code(statusCode: number): { send(payload: unknown): unknown };
}

/** The one hook surface of the instance the early refusals are installed on. */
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
 *
 * A page can also start a download with an image or a link, which carries no
 * Origin header. A browser names the site that started such a request, and
 * `none` is the only value of one the operator typed, so the rest are refused.
 */
export function refuseBackupOrigin(instance: OriginHookInstance): void {
  instance.addHook("onRequest", async (request, reply) => {
    if (!startedByPage(request)) return undefined;
    if (!isBackupRoute(request.routeOptions?.url)) return undefined;
    return reply.code(403).send(ORIGIN_REFUSAL);
  });
}

/** Whether a page, rather than a command or an address bar, sent the request. */
function startedByPage(request: OriginRequest): boolean {
  if (request.headers.origin !== undefined) return true;
  const site = request.headers["sec-fetch-site"];
  return site !== undefined && site !== "none";
}

/**
 * Refuses a restore whose media type is not the archive's, before Fastify
 * parses or buffers the body. A check inside the route handler would run too
 * late: the request's body is decoded by its media type, so a malformed JSON
 * body would answer 400 and a JSON body over the default limit 413, where the
 * restore contract answers 415 for any media type but the archive's.
 *
 * It is installed after the Origin refusal, so a request carrying both an
 * Origin header and another media type still answers 403.
 */
export function refuseBackupMediaType(instance: OriginHookInstance): void {
  instance.addHook("onRequest", async (request, reply) => {
    if (request.method !== "POST") return undefined;
    if (!isRestoreRoute(request.routeOptions?.url)) return undefined;
    if (isBackupMediaType(mediaTypeOf(request.headers["content-type"]))) return undefined;
    return reply.code(415).send(MEDIA_TYPE_REFUSAL);
  });
}

/** Whether a routed path is one of the two loopback backup routes. */
function isBackupRoute(route: string | undefined): boolean {
  if (route === undefined) return false;
  return BACKUP_ROUTE_PATHS.some((path) => route === path || route.endsWith(path));
}

/** Whether a routed path is the loopback restore route. */
function isRestoreRoute(route: string | undefined): boolean {
  if (route === undefined) return false;
  return route === RESTORE_ROUTE_PATH || route.endsWith(RESTORE_ROUTE_PATH);
}

/** The Content-Type header as one string, absent when the request sent none. */
function mediaTypeOf(header: string | string[] | undefined): string | undefined {
  if (header === undefined) return undefined;
  return Array.isArray(header) ? header[0] : header;
}
