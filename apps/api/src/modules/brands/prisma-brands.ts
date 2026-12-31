import type { ITransactionManager } from "@nathapp/nestjs-data";
import { randomUUID } from "node:crypto";
import type { Brand, BrandGuide, BrandInput, BrandProfile, BrandUpdate } from "@veyra/contracts";
import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { BRAND_LIMITS, brandNameKey, guideOf, type BrandConflict, type BrandStore } from "./brand-profile";

/** Serializes creation, so the count and the unique name are decided together. */
const CREATE_LOCK = 7_202_512_310_025n;

type Row = { id: string; name: string; revision: number; guide: Prisma.JsonValue };
const profile = (row: Row): BrandProfile =>
  ({ id: row.id, name: row.name, revision: row.revision, ...guideOf(row.guide as unknown as BrandGuide) });
const view = (row: Row & { _count: { topics: number } }): Brand => ({ ...profile(row), topics: row._count.topics });
const counted = { _count: { select: { topics: true } } } as const;
const guide = (value: BrandGuide) => guideOf(value) as unknown as Prisma.InputJsonObject;

/** Brands of the PostgreSQL store. */
export class PrismaBrands implements BrandStore {
  constructor(private readonly tx: ITransactionManager, private readonly table: (name: string) => string) {}
  private get db() {
    return this.tx.getClient<PrismaClient>();
  }

  /**
   * Whether a brand is stored, held until the transaction ends so it cannot be
   * deleted before the topic that names it is written.
   */
  async hold(id: string): Promise<boolean> {
    const rows = await this.db.$queryRawUnsafe<unknown[]>(
      `SELECT 1 FROM ${this.table("brand_profiles")} WHERE id = $1::uuid FOR KEY SHARE`, id);
    return rows.length > 0;
  }
  async listBrands() {
    return (await this.db.brandProfile.findMany({ orderBy: { seq: "asc" }, include: counted })).map(view);
  }
  async readBrand(id: string) {
    const row = await this.db.brandProfile.findUnique({ where: { id } });
    return row ? profile(row) : null;
  }
  async createBrand(input: BrandInput): Promise<Brand | BrandConflict> {
    return this.tx.run(async () => {
      const db = this.db;
      await db.$executeRawUnsafe("SELECT pg_advisory_xact_lock($1::bigint)", CREATE_LOCK);
      const nameKey = brandNameKey(input.name);
      if (await db.brandProfile.count() >= BRAND_LIMITS.brands || await db.brandProfile.findUnique({ where: { nameKey } }))
        return { conflict: true as const };
      return view(await db.brandProfile.create({
        data: { id: randomUUID(), name: input.name, nameKey, revision: 1, guide: guide(input) }, include: counted }));
    });
  }
  async saveBrand(id: string, update: BrandUpdate): Promise<Brand | BrandConflict | null> {
    return this.tx.run(async () => {
      const db = this.db;
      // The revision in the condition is the guard: only one of two savers matches it.
      const { count } = await db.brandProfile.updateMany({
        where: { id, revision: update.revision }, data: { revision: update.revision + 1, guide: guide(update) } });
      const row = await db.brandProfile.findUnique({ where: { id }, include: counted });
      if (!row) return null;
      return count === 0 ? { conflict: true as const } : view(row);
    });
  }
  async deleteBrand(id: string) {
    return (await this.db.brandProfile.deleteMany({ where: { id } })).count > 0;
  }
}
