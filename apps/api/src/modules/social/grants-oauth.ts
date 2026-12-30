import { createHash, randomBytes } from "node:crypto";
import type { Account } from "@veyra/contracts";

export interface Candidate {
  nativeId: string;
  name: string;
  token: string;
  expiresAt: number;
}
const scopes = {
  facebook: [
    "pages_show_list",
    "pages_read_engagement",
    "pages_manage_posts",
    ...(process.env.VEYRA_SOCIAL_SYNC === "1"
      ? ["pages_read_user_content", "pages_manage_engagement"]
      : []),
  ],
  instagram: [
    "instagram_business_basic",
    "instagram_business_content_publish",
    ...(process.env.VEYRA_SOCIAL_SYNC === "1"
      ? ["instagram_business_manage_comments"]
      : []),
  ],
  x: ["tweet.read", "tweet.write", "users.read"],
};
const graph = "https://graph.facebook.com/v27.0";
export function requireGrant(condition: unknown): asserts condition {
  if (!condition) throw new Error("Connection unavailable");
}
function field(value: unknown) {
  requireGrant(
    typeof value === "string" && value.trim() && value.length < 16384,
  );
  return value;
}
function identity(value: unknown) {
  const id = field(value);
  requireGrant(/^\d{1,32}$/.test(id));
  return id;
}
function record(value: unknown): Record<string, unknown> {
  requireGrant(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}
async function request(
  url: string,
  headers: Record<string, string> = {},
  body?: URLSearchParams | FormData,
) {
  const response = await fetch(url, {
    headers,
    method: body ? "POST" : "GET",
    body,
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  requireGrant(response.ok);
  return record(await response.json());
}
function checkScopes(granted: unknown, needed: string[]) {
  const list = Array.isArray(granted) ? granted : field(granted).split(/[, ]+/);
  requireGrant(needed.every((s) => list.includes(s)));
}

export function begin(account: Account) {
  const network = account.network;
  requireGrant(
    network === "facebook" || network === "instagram" || network === "x",
  );
  const prefix = "VEYRA_SOCIAL_" + network.toUpperCase() + "_";
  const client_id = field(process.env[prefix + "CLIENT_ID"]);
  const secret = field(process.env[prefix + "CLIENT_SECRET"]);
  const redirect_uri = field(process.env[prefix + "REDIRECT_URI"]);
  const callback = new URL(redirect_uri);
  requireGrant(
    callback.protocol === "https:" &&
      !callback.username &&
      !callback.password &&
      callback.origin + callback.pathname === redirect_uri,
  );
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const url = new URL(
    {
      facebook: "https://www.facebook.com/v27.0/dialog/oauth",
      instagram: "https://www.instagram.com/oauth/authorize",
      x: "https://x.com/i/oauth2/authorize",
    }[network],
  );
  url.search = new URLSearchParams({
    client_id,
    redirect_uri,
    response_type: "code",
    state,
    scope: scopes[network].join(network === "x" ? " " : ","),
  }).toString();
  if (network === "x") {
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set(
      "code_challenge",
      createHash("sha256").update(verifier).digest("base64url"),
    );
  }
  async function discover(redirect: unknown): Promise<Candidate[]> {
    const result = new URL(field(redirect));
    const params = result.searchParams;
    requireGrant(
      result.origin + result.pathname === redirect_uri &&
        !result.username &&
        !result.password &&
        !params.has("error") &&
        params.getAll("state").length === 1 &&
        params.get("state") === state &&
        params.getAll("code").length === 1,
    );
    const code = field(params.get("code"));
    const body = {
      code,
      grant_type: "authorization_code",
      redirect_uri,
      client_id,
    };
    const issued = Date.now();
    let response;
    if (network === "x") {
      const auth = Buffer.from(client_id + ":" + secret).toString("base64");
      response = await request(
        "https://api.x.com/2/oauth2/token",
        { Authorization: "Basic " + auth },
        new URLSearchParams({ ...body, code_verifier: verifier }),
      );
    } else if (network === "instagram") {
      const form = new FormData();
      for (const [key, value] of Object.entries({
        ...body,
        client_secret: secret,
      }))
        form.set(key, value);
      response = await request(
        "https://api.instagram.com/oauth/access_token",
        {},
        form,
      );
    } else {
      response = await request(
        graph + "/oauth/access_token",
        {},
        new URLSearchParams({ ...body, client_secret: secret }),
      );
    }
    const token = field(response.access_token);
    const seconds = Number(
      response.expires_in ?? (network === "instagram" ? 3600 : 0),
    );
    requireGrant(Number.isSafeInteger(seconds) && seconds > 60);
    const expiresAt = issued + (Math.min(seconds, 7200) - 60) * 1000;
    const headers = { Authorization: "Bearer " + token };
    if (network === "x") {
      checkScopes(response.scope, scopes.x);
      const me = record(
        (await request("https://api.x.com/2/users/me", headers)).data,
      );
      return [
        {
          nativeId: identity(me.id),
          name: field(me.username),
          token,
          expiresAt,
        },
      ];
    }
    if (network === "instagram") {
      checkScopes(response.permissions, scopes.instagram);
      const me = await request(
        "https://graph.instagram.com/v27.0/me?fields=user_id,username,account_type",
        headers,
      );
      requireGrant(
        ["BUSINESS", "MEDIA_CREATOR", "CREATOR"].includes(
          field(me.account_type),
        ),
      );
      return [
        {
          nativeId: identity(me.user_id),
          name: field(me.username),
          token,
          expiresAt,
        },
      ];
    }
    const permissions = (await request(graph + "/me/permissions", headers))
      .data;
    requireGrant(Array.isArray(permissions));
    checkScopes(
      permissions
        .map(record)
        .filter((p) => p.status === "granted")
        .map((p) => p.permission),
      scopes.facebook,
    );
    const pages: Candidate[] = [];
    const endpoint =
      graph + "/me/accounts?fields=id,name,access_token,tasks&limit=100";
    let next = endpoint;
    for (let i = 0; i < 10; i++) {
      const page = await request(next, headers);
      requireGrant(Array.isArray(page.data));
      for (const item of page.data.map(record)) {
        if (
          !Array.isArray(item.tasks) ||
          !item.tasks.some(
            (t) =>
              t === "CREATE_CONTENT" || t === "PROFILE_PLUS_CREATE_CONTENT",
          )
        )
          continue;
        pages.push({
          nativeId: identity(item.id),
          name: field(item.name),
          token: field(item.access_token),
          expiresAt,
        });
      }
      const paging = record(page.paging ?? {});
      if (!paging.next) return pages;
      next =
        endpoint +
        "&after=" +
        encodeURIComponent(field(record(paging.cursors).after));
    }
    throw new Error("Too many Pages");
  }
  return { url: url.href, discover };
}
