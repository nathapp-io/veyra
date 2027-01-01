import type { ITransactionManager } from "@nathapp/nestjs-data";
import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import type { NoticeState, NoticeStore } from "./notice-rules";

/** Serializes changes, also between processes. */
const NOTICE_LOCK = 7_202_701_010_027n;
const ONE = { id: 1 };

export class PrismaNotices implements NoticeStore {
  constructor(private readonly tx: ITransactionManager) {}
  private get db() {
    return this.tx.getClient<PrismaClient>();
  }
  async readNotices() {
    const row = await this.db.telegramNotice.findUnique({ where: ONE });
    return row ? row.data as unknown as NoticeState : null;
  }
  changeNotices(change: (state: NoticeState | null) => NoticeState | null) {
    return this.tx.run(async () => {
      await this.db.$executeRawUnsafe("SELECT pg_advisory_xact_lock($1::bigint)", NOTICE_LOCK);
      const next = change(await this.readNotices());
      if (!next) { await this.db.telegramNotice.deleteMany({ where: ONE }); return null; }
      const data = next as unknown as Prisma.InputJsonObject;
      await this.db.telegramNotice.upsert({ where: ONE, create: { ...ONE, data }, update: { data } });
      return next;
    });
  }
}
