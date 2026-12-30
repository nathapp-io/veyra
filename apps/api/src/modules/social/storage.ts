import { ConflictException, ServiceUnavailableException } from "@nestjs/common";
import { isDeepStrictEqual } from "node:util";
import { Pool } from "pg";
import { titleKey, InvalidPlan } from "./ideas";
import type { SocialBoard, Delivery, Topic } from "@veyra/contracts";
import { requirePostgresUrl, topicSchemaFromUrl } from "../../config/topics";
import { emptyBoard } from "./board";

// Parents precede children on insert. Delete in reverse order on reconciliation.
const tables = [
  "Brand",
  "Account",
  "Group",
  "Idea",
  "Experiment",
  "Post",
  "Metric",
  "Event",
  "Conversation",
  "Charge",
] as const;
type Table = (typeof tables)[number];
type Entry = {
  kind: Table;
  id: string;
  parentId?: string;
  ordinal: number;
  data: unknown;
};
type Row = Entry & { revision: number; created: number };
const key = (kind: Table, id: string) => kind + ":" + id;
const versionKey = (entry: Entry) => key(entry.kind, entry.id);

function entries(b: SocialBoard) {
  const result = new Map<string, Entry>();
  function add(
    kind: Table,
    id: string,
    index: number,
    data: unknown,
    parentId?: string,
  ) {
    result.set(key(kind, id), { kind, id, parentId, ordinal: index + 1, data });
  }
  b.brands.forEach((s, i) => add("Brand", s, i, s));
  b.accounts.forEach((a, i) => add("Account", a.id, i, a, a.brand));
  b.groups?.forEach((g, i) => add("Group", String(i + 1), i, g, g.brand));
  b.experiments?.forEach((e, i) =>
    add("Experiment", e.id, i, e, e.plan.account),
  );
  b.ideas?.forEach((idea, i) => add("Idea", idea.id, i, idea, idea.account));
  b.posts.forEach(({ metrics, history, ...p }, i) => {
    add("Post", p.id, i, p, p.account);
    metrics.forEach((m, j) => add("Metric", p.id + ":" + m.hours, j, m, p.id));
    history.forEach((e, j) => add("Event", p.id + ":" + (j + 1), j, e, p.id));
  });
  b.inbox.forEach((t, i) => add("Conversation", t.id, i, t, t.account));
  b.charges?.forEach((c, i) => add("Charge", String(i + 1), i, c));
  return result;
}
function assemble(version: number, rows: Row[]) {
  const b = emptyBoard();
  b.version = version;
  const posts = new Map<string, Delivery>();
  for (const kind of tables) {
    const newestFirst =
      kind === "Conversation" ||
      kind === "Post" ||
      kind === "Idea" ||
      kind === "Experiment";
    const records = rows
      .filter((r) => r.kind === kind)
      .sort(
        (a, b) =>
          (newestFirst ? -1 : 1) * (a.created - b.created) ||
          a.ordinal - b.ordinal,
      );
    for (const r of records) {
      switch (kind) {
        case "Brand":
          b.brands.push(r.data as string);
          break;
        case "Account":
          b.accounts.push(r.data as SocialBoard["accounts"][number]);
          break;
        case "Group":
          (b.groups ??= []).push(
            r.data as NonNullable<SocialBoard["groups"]>[number],
          );
          break;
        case "Experiment":
          (b.experiments ??= []).push(
            r.data as NonNullable<SocialBoard["experiments"]>[number],
          );
          break;
        case "Idea":
          (b.ideas ??= []).push(
            r.data as NonNullable<SocialBoard["ideas"]>[number],
          );
          break;
        case "Post": {
          const p = { ...(r.data as Delivery), metrics: [], history: [] };
          b.posts.push(p);
          posts.set(r.id, p);
          break;
        }
        case "Metric":
          posts
            .get(r.parentId!)!
            .metrics.push(r.data as Delivery["metrics"][number]);
          break;
        case "Event":
          posts
            .get(r.parentId!)!
            .history.push(r.data as Delivery["history"][number]);
          break;
        case "Conversation":
          b.inbox.push(r.data as SocialBoard["inbox"][number]);
          break;
        case "Charge":
          (b.charges ??= []).push(
            r.data as NonNullable<SocialBoard["charges"]>[number],
          );
          break;
      }
    }
  }
  return b;
}

export class PlannerStorage {
  private accepting = false;
  private memory = emptyBoard();
  private pool?: Pool;
  private closing?: Promise<void>;
  private schema = "";
  private versions = new WeakMap<SocialBoard, Map<string, number>>();
  private memoryVersions = new Map<string, number>();
  constructor(url?: string) {
    if (url !== undefined) {
      const checked = requirePostgresUrl(url);
      this.schema =
        '"' +
        (topicSchemaFromUrl(checked) ?? "public").replaceAll('"', '""') +
        '".';
      this.pool = new Pool({ connectionString: checked, max: 2 });
      this.pool.on("error", () => {
        /* The next request reports a sanitized error. */
      });
    }
  }
  get durable() {
    return !!this.pool;
  }
  async close() {
    if (this.pool) await (this.closing ??= this.pool.end());
  }
  private table(kind: Table | "Board") {
    return this.schema + '"Social' + kind + '"';
  }
  async read(): Promise<SocialBoard> {
    if (!this.pool) {
      const b = structuredClone(this.memory);
      this.versions.set(b, new Map(this.memoryVersions));
      return b;
    }
    try {
      // One statement gives all collections the same PostgreSQL snapshot.
      const sql = tables
        .map(
          (kind) =>
            `SELECT '${kind}' AS kind,id,revision,created,ordinal,${["Brand", "Charge"].includes(kind) ? "NULL" : '"parentId"'} AS "parentId",data FROM ${this.table(kind)}`,
        )
        .join(" UNION ALL ");
      const result = await this.pool.query<Row & { version: number }>(
        `SELECT version,records.* FROM ${this.table("Board")} meta LEFT JOIN (${sql}) records ON true WHERE meta.id=1`,
      );
      const rows = result.rows.filter((r) => r.kind);
      const board = assemble(result.rows[0].version, rows);
      this.versions.set(
        board,
        new Map(rows.map((r) => [versionKey(r), r.revision])),
      );
      return board;
    } catch {
      throw new ServiceUnavailableException();
    }
  }
  // An older UI version may act on unchanged records only. Bulk operations
  // check each target. Cross-record invariants still use a fresh snapshot.
  assertFresh(b: SocialBoard, expected: number, targets: string[]) {
    if (expected === b.version) return;
    const revisions = this.versions.get(b);
    if (
      !Number.isSafeInteger(expected) ||
      expected < 0 ||
      expected > b.version ||
      !targets.length ||
      !revisions ||
      targets.some((t) => (revisions.get(t) ?? Infinity) > expected)
    )
      throw new ConflictException();
  }
  async save(
    next: SocialBoard,
    base?: SocialBoard,
    acceptance?: { topic: Topic; insertMemory: () => Promise<Topic> },
  ) {
    const old = base ?? (await this.read());
    if (next.version !== old.version + 1) throw new ConflictException();
    const before = entries(old),
      after = entries(next);
    const updates = [...after.values()].filter(
      (e) => !isDeepStrictEqual(e.data, before.get(versionKey(e))?.data),
    );
    const deletes = [...before.values()]
      .filter((e) => !after.has(versionKey(e)))
      .reverse();
    // Changes to nested collections also advance their publication revision.
    const affected = new Set(
      [...updates, ...deletes]
        .filter((e) => e.kind === "Event" || e.kind === "Metric")
        .map((e) => e.parentId),
    );
    for (const id of affected) {
      const post = after.get(key("Post", id!));
      if (post && !updates.includes(post)) updates.unshift(post);
    }
    // Only independent edits can merge over a concurrent commit. New slots,
    // account state changes, budget reservations and imports need a fresh board.
    const independent =
      !!base &&
      !deletes.length &&
      updates.every((e) => {
        if (e.kind === "Conversation") return before.has(versionKey(e));
        if (e.kind === "Event" || e.kind === "Metric") return true;
        if (e.kind !== "Post") return false;
        const prior = before.get(versionKey(e))?.data as Delivery | undefined;
        const p = e.data as Delivery;
        return (
          !!prior &&
          !prior.dispatch &&
          !p.dispatch &&
          (p.state === "draft" ||
            (p.state === "recorded" && prior.state === "recorded"))
        );
      });
    if (!this.pool) {
      if (this.accepting || this.memory.version !== old.version)
        throw new ConflictException();
      if (acceptance) {
        this.accepting = true;
        try {
          await acceptance.insertMemory();
        } finally {
          this.accepting = false;
        }
      }
      this.memory = structuredClone(next);
      for (const e of updates)
        this.memoryVersions.set(versionKey(e), next.version);
      for (const e of deletes) this.memoryVersions.delete(versionKey(e));
      return;
    }
    const db = await this.pool.connect().catch(() => {
      throw new ServiceUnavailableException();
    });
    try {
      await db.query("BEGIN");
      const stamp = await db.query(
        `UPDATE ${this.table("Board")} SET version=version+1 WHERE id=1 RETURNING version`,
      );
      const revision = stamp.rows[0].version;
      if (revision !== next.version && !independent)
        throw new ConflictException();
      if (acceptance) {
        // Keep the final library check, draft and decision in one transaction.
        const topic = acceptance.topic;
        const table = this.schema + '"topics"';
        await db.query("LOCK TABLE " + table + " IN SHARE ROW EXCLUSIVE MODE");
        const { rows } = await db.query<{ title: string }>(
          "SELECT title FROM " + table,
        );
        const key = titleKey(topic.title);
        if (rows.some((t) => titleKey(t.title) === key))
          throw new InvalidPlan(
            "This title already exists in the library. Edit the idea first.",
          );
        await db.query(
          "INSERT INTO " +
            table +
            " (id,title,format,style) VALUES ($1,$2,$3,$4)",
          [topic.id, topic.title, topic.format, topic.style ?? null],
        );
      }
      for (const kind of [...tables].reverse()) {
        const ids = deletes.filter((e) => e.kind === kind).map((e) => e.id);
        if (!ids.length) continue;
        const r = await db.query(
          `DELETE FROM ${this.table(kind)} WHERE id=ANY($1::text[]) AND revision<=$2`,
          [ids, old.version],
        );
        if (r.rowCount !== ids.length) throw new ConflictException();
      }
      // Keep parent order and check every revision while holding the board lock.
      for (const kind of tables) {
        const table = this.table(kind);
        const rows = updates.filter((e) => e.kind === kind);
        const changed = rows.filter((e) => before.has(versionKey(e)));
        const added = rows.filter((e) => !before.has(versionKey(e)));
        if (changed.length) {
          const r = await db.query(
            `UPDATE ${table} AS target SET data=src.data,revision=$2
             FROM jsonb_to_recordset($1::jsonb) AS src(id text,data jsonb)
             WHERE target.id=src.id AND target.revision<=$3`,
            [JSON.stringify(changed), revision, old.version],
          );
          if (r.rowCount !== changed.length) throw new ConflictException();
        }
        if (added.length) {
          const parent = added[0].parentId === undefined ? "" : ',"parentId"';
          const r = await db.query(
            `INSERT INTO ${table} (id,data,revision,created,ordinal${parent})
             SELECT id,data,$2,$2,ordinal${parent}
             FROM jsonb_to_recordset($1::jsonb) AS src(id text,data jsonb,ordinal integer,"parentId" text)`,
            [JSON.stringify(added), revision],
          );
          if (r.rowCount !== added.length) throw new ConflictException();
        }
      }
      await db.query("COMMIT");
    } catch (e) {
      await db.query("ROLLBACK").catch(() => {});
      if (e instanceof InvalidPlan) throw e;
      if (
        e instanceof ConflictException ||
        (e as { code?: string }).code === "23505"
      )
        throw new ConflictException();
      throw new ServiceUnavailableException();
    } finally {
      db.release();
    }
  }
}
