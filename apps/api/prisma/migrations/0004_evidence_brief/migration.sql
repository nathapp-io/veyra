-- Evidence brief storage: append-only snapshots whose frozen evidence keeps a
-- private copy of each captured claim's verification counter. The counter is
-- added to existing rows at zero and increments when a claim loses verification.

ALTER TABLE "claims" ADD COLUMN "verificationLosses" INTEGER NOT NULL DEFAULT 0
  CHECK ("verificationLosses" >= 0);

CREATE TABLE "brief_snapshots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "topicId" UUID NOT NULL REFERENCES "topics"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
    "version" INTEGER NOT NULL CHECK ("version" >= 1),
    "direction" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,

    CONSTRAINT "brief_snapshots_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "brief_snapshots_topicId_version_key" UNIQUE ("topicId", "version")
);
