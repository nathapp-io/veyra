import { createHash, randomBytes } from "node:crypto";
import type { Account } from "@veyra/contracts";

export interface Candidate extends Credentials {
  nativeId: string;
  name: string;
}
export interface Credentials {
  refreshToken?: string;
  instagramIssuedAt?: number;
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
export class RejectedGrant extends Error {}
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
  if (response.status === 400 || response.status === 401) {
    const { error } = record(await response.json());
    if (
      error === "invalid_grant" ||
      (typeof error === "object" &&
        error &&
        "code" in error &&
        error.code === 190)
    )
      throw new RejectedGrant();
  }
  requireGrant(response.ok);
  return record(await response.json());
}
function checkScopes(granted: unknown, needed: string[]) {
  const list = Array.isArray(granted) ? granted : field(granted).split(/[, ]+/);
  requireGrant(needed.every((s) => list.includes(s)));
}

const day = 86400000;
export function renewalEnabled() {
  return process.env.VEYRA_SOCIAL_RENEW === "1";
}

function lifetime(
  response: Record<string, unknown>,
  issued: number,
  long: boolean,
) {
  const seconds = Number(response.expires_in);
  requireGrant(Number.isSafeInteger(seconds) && seconds > 60);
  return issued + Math.min((seconds - 60) * 1000, long ? 60 * day : 7140000);
}

export async function refresh(
  network: Account["network"],
  old: Credentials,
): Promise<Credentials> {
  const issued = Date.now();
  requireGrant(renewalEnabled());
  if (network === "instagram") {
    requireGrant(
      old.instagramIssuedAt &&
        issued >= old.instagramIssuedAt + day &&
        issued < old.expiresAt,
    );
    const response = await request(
      "https://graph.instagram.com/refresh_access_token?" +
        new URLSearchParams({
          grant_type: "ig_refresh_token",
          access_token: old.token,
        }),
    );
    return {
      token: field(response.access_token),
      expiresAt: lifetime(response, issued, true),
      instagramIssuedAt: Date.now(),
    };
  }
  requireGrant(network === "x" && old.refreshToken);
  const client_id = field(process.env.VEYRA_SOCIAL_X_CLIENT_ID);
  const secret = field(process.env.VEYRA_SOCIAL_X_CLIENT_SECRET);
  const auth = Buffer.from(client_id + ":" + secret).toString("base64");
  const response = await request(
    "https://api.x.com/2/oauth2/token",
    { Authorization: "Basic " + auth },
    new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: old.refreshToken,
      client_id,
    }),
  );
  if (response.scope !== undefined)
    checkScopes(response.scope, [...scopes.x, "offline.access"]);
  return {
    token: field(response.access_token),
    refreshToken: field(response.refresh_token ?? old.refreshToken),
    expiresAt: lifetime(response, issued, false),
  };
}

export function begin(account: Account) {
  const network = account.network;
  requireGrant(
    network === "facebook" || network === "instagram" || network === "x",
  );
  const renew = renewalEnabled();
  const needed =
    network === "x" && renew
      ? [...scopes.x, "offline.access"]
      : scopes[network];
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
    scope: needed.join(network === "x" ? " " : ","),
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
    let token = field(response.access_token);
    if (network === "instagram")
      checkScopes(response.permissions, scopes.instagram);
    if (renew && network !== "x") {
      requireGrant(renewalEnabled());
      response =
        network === "instagram"
          ? await request(
              "https://graph.instagram.com/access_token?" +
                new URLSearchParams({
                  grant_type: "ig_exchange_token",
                  client_secret: secret,
                  access_token: token,
                }),
            )
          : await request(
              graph +
                "/oauth/access_token?" +
                new URLSearchParams({
                  grant_type: "fb_exchange_token",
                  client_id,
                  client_secret: secret,
                  fb_exchange_token: token,
                }),
            );
      token = field(response.access_token);
    } else if (network === "instagram") response.expires_in ??= 3600;
    const expiresAt = lifetime(response, issued, renew && network !== "x");
    const headers = { Authorization: "Bearer " + token };
    if (network === "x") {
      checkScopes(response.scope, needed);
      const me = record(
        (await request("https://api.x.com/2/users/me", headers)).data,
      );
      return [
        {
          nativeId: identity(me.id),
          refreshToken: renew ? field(response.refresh_token) : undefined,
          name: field(me.username),
          token,
          expiresAt,
        },
      ];
    }
    if (network === "instagram") {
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
          instagramIssuedAt: renew ? Date.now() : undefined,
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
