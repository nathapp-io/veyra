import type { Account } from "@veyra/contracts";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { vault } from "./vault";
import { requireGrant, type Credentials } from "./grants-oauth";

function context(a: Account, nativeId: string, expiresAt: number) {
  return Buffer.from(JSON.stringify([a.id, a.network, nativeId, expiresAt]));
}
export function connect(
  a: Account,
  {
    nativeId,
    token,
    expiresAt,
    refreshToken,
    instagramIssuedAt,
  }: Credentials & { nativeId: string },
  previous?: Stored,
) {
  requireGrant(!a.restoredIdentity || a.restoredIdentity === nativeId);
  requireGrant(
    expiresAt > Date.now() ||
      (previous && expiresAt <= Date.now() && token === ""),
  );
  vault((db, key) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(context(a, nativeId, expiresAt));
    const generation = previous?.generation ?? iv.toString("hex");
    const payload = JSON.stringify({
      token,
      refreshToken,
      instagramIssuedAt,
      generation,
    });
    const ciphertext = Buffer.concat([
      cipher.update("\0" + payload, "utf8"),
      cipher.final(),
    ]);
    const sealed = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
    // Compare the original ciphertext, so disconnect and manual reconnect win
    // even if the provider returns a rotated token after the user's action.
    if (previous) {
      db.prepare(
        "UPDATE grants SET sealed=?,expiresAt=? WHERE account=? AND network=? AND nativeId=? AND sealed=?",
      ).run(sealed, expiresAt, a.id, a.network, nativeId, previous.sealed);
      return;
    }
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
export interface Stored extends Credentials {
  generation: string;
  sealed: Uint8Array;
  nativeId: string;
}

export function boundIdentity(a: Account) {
  return vault((db) => {
    const row = db
      .prepare("SELECT nativeId,network FROM grants WHERE account=?")
      .get(a.id);
    if (!row) return a.restoredIdentity;
    requireGrant(
      row.network === a.network &&
        typeof row.nativeId === "string" &&
        (!a.restoredIdentity || a.restoredIdentity === row.nativeId),
    );
    return row.nativeId;
  });
}

export function lookup(a: Account): Stored | undefined {
  return vault((db, key) => {
    const row = db
      .prepare("SELECT * FROM grants WHERE account=? AND network=?")
      .get(a.id, a.network);
    if (!row) return;
    const { nativeId, expiresAt, sealed } = row;
    requireGrant(typeof nativeId === "string" && typeof expiresAt === "number");
    requireGrant(!a.restoredIdentity || a.restoredIdentity === nativeId);
    if (!sealed) return;
    requireGrant(sealed instanceof Uint8Array);
    const cipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
    cipher.setAAD(context(a, nativeId, expiresAt));
    cipher.setAuthTag(sealed.subarray(12, 28));
    const payload = Buffer.concat([
      cipher.update(sealed.subarray(28)),
      cipher.final(),
    ]).toString();
    // Legacy encrypted plaintext contains just the token. Preserve its IV-based generation.
    const data = payload.startsWith("\0")
      ? JSON.parse(payload.slice(1))
      : {
          token: payload,
          generation: Buffer.from(sealed.subarray(0, 12)).toString("hex"),
        };
    requireGrant(
      typeof data.token === "string" &&
        (data.token || expiresAt <= Date.now()) &&
        typeof data.generation === "string",
    );
    return { ...data, nativeId, expiresAt, sealed };
  });
}
