import { DatabaseSync } from "node:sqlite";
import { isAbsolute } from "node:path";
import { openSync, closeSync, constants, fstatSync } from "node:fs";
import { requireGrant } from "./grants-oauth";
export function vault<T>(action: (db: DatabaseSync, key: Buffer) => T) {
  const file = process.env.VEYRA_SOCIAL_GRANTS_FILE;
  const hex = process.env.VEYRA_SOCIAL_GRANTS_KEY;
  requireGrant(file && isAbsolute(file) && hex && /^[0-9a-f]{64}$/i.test(hex));
  const fd = openSync(
    file,
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    const stat = fstatSync(fd);
    requireGrant(stat.isFile() && !(stat.mode & 0o077));
  } finally {
    closeSync(fd);
  }
  const db = new DatabaseSync(file);
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS grants(account TEXT PRIMARY KEY,network TEXT NOT NULL,nativeId TEXT NOT NULL,expiresAt INTEGER NOT NULL,sealed BLOB,UNIQUE(network,nativeId))",
    );
    return action(db, Buffer.from(hex, "hex"));
  } finally {
    db.close();
  }
}
// Separate from database dumps. A previously attempted step cannot be repeated
// by rolling the planner database back to an older version.
export function reserveStep(id: string, step: number) {
  return vault((db) => {
    db.exec(
      "CREATE TABLE IF NOT EXISTS attempted(id TEXT PRIMARY KEY, step INTEGER NOT NULL)",
    );
    return (
      db
        .prepare(
          "INSERT INTO attempted VALUES(?,?) ON CONFLICT(id) DO UPDATE SET step=excluded.step WHERE attempted.step<excluded.step",
        )
        .run(id, step).changes === 1
    );
  });
}

// A restored planner cannot revive an approval cancelled after its snapshot.
export function revokeApproval(id: string) {
  reserveStep(id, Number.MAX_SAFE_INTEGER);
}
