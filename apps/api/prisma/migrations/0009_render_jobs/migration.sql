-- Private render preparation jobs. Each row freezes the six confirmed slot ids
-- of one saved Video revision at admission, so later edits never rewrite them.
-- The whole lifecycle is created here: the queued row of US-002 plus the lease,
-- deadline and receipt columns claim and report persist. The frozen ids were
-- copied from validated media_slots rows, so the composite revision key alone
-- keeps a job on its own topic. Nothing existing is rewritten.

CREATE TABLE "render_jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "topicId" UUID NOT NULL,
    "revisionId" UUID NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "hookAssetId" UUID NOT NULL,
    "setupAssetId" UUID NOT NULL,
    "changeAssetId" UUID NOT NULL,
    "resultAssetId" UUID NOT NULL,
    "takeawayAssetId" UUID NOT NULL,
    "audioAssetId" UUID,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "lease" UUID,
    "leaseExpiresAt" TIMESTAMPTZ,
    "receiptVersion" INTEGER,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "render_jobs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "render_jobs_dedupeKey_key" UNIQUE ("dedupeKey"),
    CONSTRAINT "render_jobs_state_check"
        CHECK ("state" IN ('queued', 'running', 'prepared')),
    CONSTRAINT "render_jobs_progress_check"
        CHECK ("progress" IN (0, 50, 100)),
    CONSTRAINT "render_jobs_receiptVersion_check"
        CHECK ("receiptVersion" IS NULL OR "receiptVersion" = 1),
    -- Prepared is terminal: it is progress 100 with the version 1 receipt, and
    -- no other state may carry either.
    CONSTRAINT "render_jobs_prepared_check"
        CHECK (("state" = 'prepared') = ("progress" = 100)),
    CONSTRAINT "render_jobs_receipt_check"
        CHECK (("state" = 'prepared') = ("receiptVersion" IS NOT NULL)),
    CONSTRAINT "render_jobs_topicId_fkey"
        FOREIGN KEY ("topicId") REFERENCES "topics"("id")
        ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT "render_jobs_topicId_revisionId_fkey"
        FOREIGN KEY ("topicId", "revisionId") REFERENCES "output_revisions"("topicId", "id")
        ON UPDATE CASCADE ON DELETE RESTRICT
);

-- Claims pick the oldest eligible row; lookups read by the unique dedupe key.
CREATE INDEX "render_jobs_state_createdAt_id_idx" ON "render_jobs"("state", "createdAt", "id");
