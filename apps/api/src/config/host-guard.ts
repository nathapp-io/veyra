import { CommonExceptionCode, JsonResponse } from "@nathapp/nestjs-common";

/** This machine's own names, with an optional port, and nothing around them. */
const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;

/** The 403 body the application filter writes, reused by the early refusal. */
const HOST_REFUSAL = JsonResponse.Error(CommonExceptionCode.FORBIDDEN, "Forbidden");

/** Whether a Host header names this machine. */
export function isLoopbackHost(host: string | undefined): boolean {
  return host !== undefined && LOOPBACK_HOST.test(host);
}

/** The one hook surface of the instance the refusal is installed on. */
export interface HostHookInstance {
  addHook(
    name: "onRequest",
    hook: (
      request: { headers: { host?: string } },
      reply: { code(statusCode: number): { send(payload: unknown): unknown } },
    ) => Promise<unknown>,
  ): unknown;
}

/**
 * Refuses a request whose Host is not this machine. The API has no
 * authentication and trusts its loopback binding, but a browser can be led
 * past that: a site that resolves its own name to 127.0.0.1 is same-origin
 * with the API, so neither CORS nor an Origin check stops it. Its Host header
 * still carries the site's name, so that is what is checked, before any
 * parser, route or store runs.
 */
export function refuseForeignHost(instance: HostHookInstance): void {
  instance.addHook("onRequest", async (request, reply) => {
    if (isLoopbackHost(request.headers.host)) return undefined;
    return reply.code(403).send(HOST_REFUSAL);
  });
}
