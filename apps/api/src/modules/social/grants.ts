import {
  Body,
  Controller,
  Headers,
  Header,
  HttpCode,
  Post,
  UnauthorizedException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { Account } from "@veyra/contracts";
import { boundIdentity, connect, lookup, type Stored } from "./grants-store";
export { boundIdentity };
import { vault } from "./vault";
import { authorize, PlannerStorage } from "./social.controller";
import {
  begin,
  refresh,
  renewalEnabled,
  RejectedGrant,
  requireGrant,
  type Candidate,
} from "./grants-oauth";

type Health = {
  state: "connected" | "expiring" | "expired" | "missing" | "unavailable";
  expiresAt?: number;
  renewable: boolean;
};

function available() {
  return process.env.VEYRA_DATABASE_URL && process.env.VEYRA_SOCIAL_OWNER_KEY;
}
function renewable(a: Account, g: Stored) {
  return (
    renewalEnabled() &&
    (a.network === "x"
      ? !!(
          g.refreshToken &&
          process.env.VEYRA_SOCIAL_X_CLIENT_ID &&
          process.env.VEYRA_SOCIAL_X_CLIENT_SECRET
        )
      : a.network === "instagram" &&
        !!g.instagramIssuedAt &&
        g.expiresAt > Date.now())
  );
}
function due(a: Account, g: Stored) {
  return (
    g.expiresAt - Date.now() <= (a.network === "x" ? 15 * 60000 : 7 * 86400000)
  );
}
export function grantHealth(a: Account): Health {
  try {
    requireGrant(available());
    if (
      !process.env.VEYRA_SOCIAL_GRANTS_FILE &&
      !process.env.VEYRA_SOCIAL_GRANTS_KEY &&
      !renewalEnabled() &&
      process.env.VEYRA_SOCIAL_LIVE !== "yes"
    )
      return { state: "missing", renewable: false };
    const g = lookup(a);
    if (!g) return { state: "missing", renewable: false };
    return {
      state:
        g.expiresAt <= Date.now()
          ? "expired"
          : due(a, g)
            ? "expiring"
            : "connected",
      expiresAt: g.expiresAt,
      renewable: !a.paused && renewable(a, g),
    };
  } catch {
    return { state: "unavailable", renewable: false };
  }
}

// One provider exchange per generation at a time in this single-instance API.
// Keep refresh material private, including in the object returned to dispatch.
const refreshing = new Map<string, Promise<void>>();
const retryAfter = new Map<string, number>();
async function rotate(a: Account, g: Stored) {
  try {
    const next = await refresh(a.network, g);
    connect(a, { ...next, nativeId: g.nativeId }, g);
  } catch (error) {
    if (error instanceof RejectedGrant) {
      // Retain only an expired marker to prompt reconnection without another exchange.
      connect(a, { nativeId: g.nativeId, token: "", expiresAt: Date.now() }, g);
      return;
    }
    // A failed exchange must never shorten a still valid grant.
    retryAfter.set(g.generation, Date.now() + 300000);
  }
}

export async function readGrant(a: Account) {
  if (!available()) return;
  try {
    let g = lookup(a);
    if (!g) return;
    if (
      !a.paused &&
      due(a, g) &&
      renewable(a, g) &&
      (retryAfter.get(g.generation) ?? 0) <= Date.now()
    ) {
      const { generation } = g;
      let pending = refreshing.get(generation);
      if (!pending) {
        retryAfter.delete(generation);
        pending = rotate(a, g).finally(() => refreshing.delete(generation));
        refreshing.set(generation, pending);
      }
      await pending;
      g = lookup(a);
      if (!g || g.generation !== generation) return;
    }
    if (g.token && g.expiresAt > Date.now()) {
      const { nativeId, expiresAt, token, generation } = g;
      return {
        nativeId,
        expiresAt,
        token,
        generation,
        renewable: renewable(a, g),
      };
    }
  } catch {
    /* Fail closed on unavailable, corrupt or inaccessible credentials. */
  }
}

export async function renewGrants(accounts: Account[]) {
  if (!renewalEnabled() || !available()) return;
  let failed = false;
  for (const a of accounts) {
    if (a.paused || (a.network !== "x" && a.network !== "instagram")) continue;
    await readGrant(a);
    try {
      const current = lookup(a);
      if (current && retryAfter.has(current.generation)) failed = true;
    } catch {
      failed = true;
    }
  }
  if (failed) throw new Error("Grant renewal unavailable");
}

type Action = {
  account: string;
  op: string;
  redirect?: string;
  nativeId?: string;
};
type Pending = { flow?: ReturnType<typeof begin>; choices?: Candidate[] };
export class Connections {
  private pending = new Map<string, Pending>();
  async run(a: Account, input: Action) {
    requireGrant(a.network !== "tiktok");
    const current = this.pending.get(a.id);
    if (input.op === "start") {
      lookup(a);
      const flow = begin(a);
      const pending: Pending = { flow };
      this.pending.set(a.id, pending);
      setTimeout(() => {
        if (this.pending.get(a.id) === pending) this.pending.delete(a.id);
      }, 300000).unref();
      return { url: flow.url };
    }
    if (input.op === "discover") {
      requireGrant(current?.flow);
      const flow = current.flow;
      delete current.flow;
      const choices = await flow.discover(input.redirect);
      requireGrant(this.pending.get(a.id) === current);
      current.choices = choices;
      return {
        choices: choices.map(({ nativeId, name }) => ({ nativeId, name })),
      };
    }
    if (input.op === "select") {
      const choice = current?.choices?.find(
        (c) => c.nativeId === input.nativeId,
      );
      requireGrant(choice);
      this.pending.delete(a.id);
      connect(a, choice);
    } else if (input.op === "disconnect") {
      this.pending.delete(a.id);
      vault((db) =>
        db
          .prepare(
            "UPDATE grants SET sealed=NULL,expiresAt=0 WHERE account=? AND network=?",
          )
          .run(a.id, a.network),
      );
    } else requireGrant(input.op === "status");
    const health = grantHealth(a);
    return {
      ...health,
      connected: health.state === "connected" || health.state === "expiring",
      nativeId: boundIdentity(a),
    };
  }
}

@Controller("social")
export class GrantsController {
  private storage = new PlannerStorage(process.env.VEYRA_DATABASE_URL);
  private connections = new Connections();
  async onModuleDestroy() {
    await this.storage.close();
  }
  @Post("grants")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async change(
    @Headers("authorization") auth: string | undefined,
    @Body() input: Action,
  ) {
    if (!process.env.VEYRA_SOCIAL_OWNER_KEY) throw new UnauthorizedException();
    authorize(auth);
    if (!this.storage.durable) throw new ServiceUnavailableException();
    const account = (await this.storage.read()).accounts.find(
      (a) => a.id === input?.account,
    );
    try {
      requireGrant(account);
      return { ret: 0, data: await this.connections.run(account, input) };
    } catch {
      return {
        ret: -422,
        message:
          "Check OAuth settings, permissions and account identity. Restart authorization if the connection expired.",
      };
    }
  }
}
