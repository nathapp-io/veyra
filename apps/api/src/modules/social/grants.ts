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
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { vault } from "./vault";
import { authorize, PlannerStorage } from "./social.controller";
import { begin, requireGrant, type Candidate } from "./grants-oauth";

function context(a: Account, nativeId: string, expiresAt: number) {
  return Buffer.from(JSON.stringify([a.id, a.network, nativeId, expiresAt]));
}
function connect(a: Account, { nativeId, expiresAt, token }: Candidate) {
  requireGrant(expiresAt > Date.now());
  vault((db, key) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(context(a, nativeId, expiresAt));
    const ciphertext = Buffer.concat([
      cipher.update(token, "utf8"),
      cipher.final(),
    ]);
    const sealed = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
    const saved = db
      .prepare(
        `INSERT INTO grants VALUES (?,?,?,?,?)
 ON CONFLICT(account) DO UPDATE SET expiresAt=excluded.expiresAt,sealed=excluded.sealed
 WHERE grants.network=excluded.network AND grants.nativeId=excluded.nativeId`,
      )
      .run(a.id, a.network, nativeId, expiresAt, sealed);
    requireGrant(saved.changes === 1);
  });
}
function lookup(a: Account) {
  return vault((db, key) => {
    const row = db
      .prepare("SELECT * FROM grants WHERE account=? AND network=?")
      .get(a.id, a.network);
    if (!row) return;
    const { nativeId, expiresAt, sealed } = row;
    requireGrant(typeof nativeId === "string" && typeof expiresAt === "number");
    if (!sealed || expiresAt <= Date.now()) return { nativeId, expiresAt };
    requireGrant(sealed instanceof Uint8Array);
    const cipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
    cipher.setAAD(context(a, nativeId, expiresAt));
    cipher.setAuthTag(sealed.subarray(12, 28));
    const token = Buffer.concat([
      cipher.update(sealed.subarray(28)),
      cipher.final(),
    ]).toString();
    return {
      nativeId,
      expiresAt,
      token,
      generation: Buffer.from(sealed.subarray(0, 12)).toString("hex"),
    };
  });
}
export async function readGrant(a: Account) {
  if (!process.env.VEYRA_DATABASE_URL || !process.env.VEYRA_SOCIAL_OWNER_KEY)
    return;
  try {
    const grant = lookup(a);
    if (grant?.token) return { ...grant, token: grant.token };
  } catch {
    /* Fail closed on unavailable, corrupt or inaccessible credentials. */
  }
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
    const grant = lookup(a);
    return {
      connected: !!grant?.token,
      nativeId: grant?.nativeId,
      expiresAt: grant?.expiresAt,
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
