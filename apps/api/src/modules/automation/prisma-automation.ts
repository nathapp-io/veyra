import type { ITransactionManager } from "@nathapp/nestjs-data";
import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { approvedRecord, type ReminderStore, type TopicPosts } from "../reminders/reminder-rules";
import type { StudioResult, StudioStartInput } from "../topics/studio-store";
import { automaticRun, type AutomaticOrigin, type AutomaticOutline, type AutomaticRun, type AutomationStore, type StandingConsent } from "./standing";

/** Serializes consent changes and automatic starts, also between processes. */
const AUTOMATION_LOCK = 7_202_701_010_026n;

/** Consents and picks of the PostgreSQL store. */
export class PrismaAutomation implements AutomationStore {
  constructor(private readonly tx: ITransactionManager, private readonly table: (name: string) => string,
    private readonly start: (input: StudioStartInput) => Promise<StudioResult>) {}
  private get db() {
    return this.tx.getClient<PrismaClient>();
  }
  private locked<T>(work: () => Promise<T>): Promise<T> {
    return this.tx.run(async () => {
      await this.db.$executeRawUnsafe("SELECT pg_advisory_xact_lock($1::bigint)", AUTOMATION_LOCK);
      return work();
    });
  }
  async listStanding() {
    const rows = await this.db.brandAutomation.findMany({ orderBy: { brandId: "asc" } });
    return rows.map(row => ({ ...(row.data as unknown as StandingConsent), brandId: row.brandId }));
  }
  changeStanding(brandId: string, change: (row: StandingConsent | null) => StandingConsent | null) {
    return this.locked(async () => {
      // The brand is held first, so a deletion cannot slip in between.
      const brand = await this.db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM ${this.table("brand_profiles")} WHERE id = $1::uuid FOR KEY SHARE`, brandId);
      if (brand.length === 0) return false;
      const row = await this.db.brandAutomation.findUnique({ where: { brandId } });
      const next = change(row ? { ...(row.data as unknown as StandingConsent), brandId: row.brandId } : null);
      if (!next) { await this.db.brandAutomation.deleteMany({ where: { brandId } }); return true; }
      const data = next as unknown as Prisma.InputJsonObject;
      await this.db.brandAutomation.upsert({ where: { brandId }, create: { brandId, data }, update: { data } });
      return true;
    });
  }
  async listTopicPosts() {
    const rows = await this.db.topicPosts.findMany({ orderBy: { topicId: "asc" } });
    return rows.map(row => ({ ...(row.data as unknown as TopicPosts), topicId: row.topicId }));
  }
  private async writeTopicPosts(topicId: string, next: TopicPosts) {
    const data = next as unknown as Prisma.InputJsonObject;
    await this.db.topicPosts.upsert({ where: { topicId }, create: { topicId, data }, update: { data } });
  }
  changeTopicPosts(topicId: string, change: Parameters<ReminderStore["changeTopicPosts"]>[1]) {
    return this.locked(async () => {
      // The topic comes second, as in an automatic start. An approval holds only the topic.
      const topic = await this.db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM ${this.table("topics")} WHERE id = $1::uuid FOR UPDATE`, topicId);
      if (topic.length === 0) return null;
      const all = await this.listTopicPosts(), row = all.find(item => item.topicId === topicId.toLowerCase()) ?? null;
      const next = change(row, { standing: await this.listStanding(), all });
      if (next === undefined) return row;
      if (next === null) { await this.db.topicPosts.deleteMany({ where: { topicId } }); return null; }
      await this.writeTopicPosts(topicId, next);
      return next;
    });
  }
  /** Runs inside the approval's transaction, which already holds the topic. */
  async approved(topicId: string, revisionId: string, now: number) {
    const standing = await this.listStanding();
    if (!standing.some(row => row.reminders)) return;
    const topic = await this.db.topic.findUnique({ where: { id: topicId }, select: { brandId: true } });
    const row = await this.db.topicPosts.findUnique({ where: { topicId } });
    const next = approvedRecord(row ? { ...(row.data as unknown as TopicPosts), topicId: row.topicId } : null, topicId.toLowerCase(), topic?.brandId ?? undefined, revisionId, standing, now);
    if (next) await this.writeTopicPosts(topicId, next);
  }
  async listPicks() {
    return this.db.$queryRawUnsafe<{ topicId: string; brandId: string }[]>(
      `SELECT p."topicId", p."brandId" FROM ${this.table("topic_picks")} p
       JOIN ${this.table("topics")} t ON t.id = p."topicId" AND t."brandId" = p."brandId" ORDER BY p.seq`);
  }
  async setPick(topicId: string, brandId: string | null) {
    if (brandId === null) { await this.db.topicPick.deleteMany({ where: { topicId } }); return true; }
    return this.tx.run(async () => {
      // Brand before topic, the order a brand's deletion locks them in.
      await this.db.$queryRawUnsafe(`SELECT 1 FROM ${this.table("brand_profiles")} WHERE id = $1::uuid FOR KEY SHARE`, brandId);
      const topic = await this.db.$queryRawUnsafe<unknown[]>(
        `SELECT 1 FROM ${this.table("topics")} WHERE id = $1::uuid AND "brandId" = $2::uuid FOR UPDATE`, topicId, brandId);
      if (topic.length === 0) return false;
      const old = await this.db.topicPick.findUnique({ where: { topicId } });
      if (old?.brandId.toLowerCase() === brandId.toLowerCase()) return true;
      if (old) await this.db.topicPick.delete({ where: { topicId } });
      await this.db.topicPick.create({ data: { topicId, brandId } });
      return true;
    });
  }
  async listAutomaticRuns(since: number): Promise<AutomaticRun[]> {
    const rows = await this.db.$queryRawUnsafe<{ outline: AutomaticOutline; saved: boolean; archived: boolean }[]>(`
      SELECT t.archived, EXISTS (SELECT 1 FROM ${this.table("output_revisions")} o WHERE o."topicId" = t.id) AS saved,
        jsonb_build_object('runId', r.id, 'topicId', r."topicId", 'generation', r.generation, 'version', r.data->'version', 'status', r.status,
          'reason', r.data->'reason', 'topic', r.data->'topic', 'auto', r.data->'auto', 'heads', r.data->'heads', 'consent', r.data->'consent',
          'acceptedExample', r.data->'acceptedExample',
          'candidates', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c->'id', 'output', c->'output', 'dependencies', c->'dependencies') ORDER BY n), '[]'::jsonb)
            FROM jsonb_array_elements(r.data->'candidates') WITH ORDINALITY AS x(c, n)),
          'steps', (SELECT COALESCE(jsonb_agg(jsonb_build_object('key', s->'key', 'stage', s->'stage', 'state', s->'state', 'invalidated', s->'invalidated',
            'billable', s->'billable', 'attempts', s->'attempts', 'consentDigest', s->'consentDigest') ORDER BY n), '[]'::jsonb)
            FROM jsonb_array_elements(r.data->'steps') WITH ORDINALITY AS y(s, n))) AS outline
      FROM ${this.table("studio_runs")} r JOIN ${this.table("topics")} t ON t.id = r."topicId"
      WHERE jsonb_typeof(r.data->'auto') = 'object' AND ((r.data->'auto'->>'startedAt')::bigint >= $1::bigint OR r.status <> 'stopped')
      ORDER BY (r.data->'auto'->>'startedAt')::bigint, r.id`, BigInt(since));
    return rows.map(({ outline, saved, archived }) => automaticRun(outline, saved, archived));
  }
  startAutomatic(input: StudioStartInput & { topicId: string; auto: AutomaticOrigin }, since: number,
    allowed: (standing: StandingConsent[], runs: AutomaticRun[]) => boolean) {
    return this.locked(async (): Promise<StudioResult> => {
      const picked = (await this.listPicks()).some(pick => pick.topicId === input.topicId && pick.brandId === input.auto.brandId);
      if (!picked || !allowed(await this.listStanding(), await this.listAutomaticRuns(since))) return { conflict: true };
      const run = await this.start(input);
      if (run && !("conflict" in run)) await this.db.topicPick.deleteMany({ where: { topicId: input.topicId } });
      return run;
    });
  }
}
