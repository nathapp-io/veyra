import { NextResponse, type NextRequest } from "next/server";

/** This machine's own names, with an optional port, and nothing around them. */
const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;

/**
 * Refuses a request whose Host is not this machine, before a page or a rewrite
 * to the API answers it. The rewrite replaces the Host the API sees, so the
 * API's own check cannot catch a foreign name that arrived here: a site that
 * resolves its own name to 127.0.0.1 has to be stopped on the way in.
 */
export function proxy(request: NextRequest): NextResponse {
  const host = request.headers.get("host");
  if (host !== null && LOOPBACK_HOST.test(host)) return NextResponse.next();
  return new NextResponse("Forbidden", { status: 403 });
}

/** Everything but the compiled scripts and styles, which hold no saved content. */
export const config = { matcher: ["/((?!_next/static/).*)"] };
