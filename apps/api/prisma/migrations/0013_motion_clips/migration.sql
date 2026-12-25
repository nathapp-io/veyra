-- Private motion clip jobs. Each job freezes one confirmed still of a saved
-- Video beat: the exact trimmed direction, the source asset, the beat, the
-- seed, the pinned workflow and the consent the creator gave, so later script
-- edits, slot changes and imports never reach a queued or running attempt. The
-- whole lifecycle is created here: the queued row of US-002 plus the lease, the
-- deadline, the private candidate bytes and the promoted asset reference that
-- claim, finish and choice persist. The frozen ids were copied from validated
-- media_slots, so the composite ownership keys keep a job on its own topic and
-- its own source. Nothing existing is rewritten and no import is touched: a
-- promoted clip is an ordinary asset row that the job relation derives
-- provenance for, so the clip is stored exactly once.

CREATE TABLE "motion_jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "topicId" UUID NOT NULL,
    "revisionId" UUID NOT NULL,
    "beat" TEXT NOT NULL,
    "sourceAssetId" UUID NOT NULL,
    "direction" TEXT NOT NULL,
    "seed" INTEGER NOT NULL,
    "workflow" TEXT NOT NULL DEFAULT 'wan22-i2v-v1',
    -- The explicit permission to animate this still and send it to the
    -- operator's ComfyUI instance; it is stored with the job it was given for.
    "allowTransfer" BOOLEAN NOT NULL,
    -- The creator's own request identity, unique within one revision, and the
    -- canonical key of the body it answered so a changed body conflicts.
    "requestId" UUID NOT NULL,
    "requestKey" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'queued',
    -- The generated asset this job promoted; null until the creator first uses
    -- the clip, and kept afterwards so a restore never discards it.
    "assetId" UUID,
    "lease" UUID,
    "leaseExpiresAt" TIMESTAMPTZ,
    "seq" SERIAL NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "motion_jobs_pkey" PRIMARY KEY ("id"),
    -- The composite reference target for the candidate bytes.
    CONSTRAINT "motion_jobs_topicId_id_key" UNIQUE ("topicId", "id"),
    CONSTRAINT "motion_jobs_beat_check"
        CHECK ("beat" IN ('Hook', 'Setup', 'Change', 'Result', 'Takeaway')),
    -- The direction is trimmed before storage and counted in code points.
    CONSTRAINT "motion_jobs_direction_check"
        CHECK (char_length("direction") BETWEEN 1 AND 500),
    CONSTRAINT "motion_jobs_seed_check"
        CHECK ("seed" >= 0 AND "seed" <= 2147483647),
    -- One pinned workflow version and one consent: a job is never a version it
    -- was not admitted for, and consent is never inferred from an import.
    CONSTRAINT "motion_jobs_workflow_check"
        CHECK ("workflow" = 'wan22-i2v-v1'),
    CONSTRAINT "motion_jobs_allowTransfer_check" CHECK ("allowTransfer"),
    CONSTRAINT "motion_jobs_state_check"
        CHECK ("state" IN ('queued', 'running', 'interrupted', 'ready', 'failed')),
    -- A running attempt always holds a lease and a deadline; nothing else does.
    CONSTRAINT "motion_jobs_running_lease_check"
        CHECK (("state" = 'running') = ("lease" IS NOT NULL AND "leaseExpiresAt" IS NOT NULL)),
    -- One row per revision and request id: a repeat of that id is found before
    -- any fresh admission is compared.
    CONSTRAINT "motion_jobs_topicId_revisionId_requestId_key"
        UNIQUE ("topicId", "revisionId", "requestId"),
    -- One promoted clip belongs to exactly one job, so a clip is never shared
    -- between revisions or beats; every unpublished job carries null, which no
    -- unique constraint counts.
    CONSTRAINT "motion_jobs_topicId_assetId_key" UNIQUE ("topicId", "assetId"),
    CONSTRAINT "motion_jobs_topicId_fkey"
        FOREIGN KEY ("topicId") REFERENCES "topics"("id")
        ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT "motion_jobs_topicId_revisionId_fkey"
        FOREIGN KEY ("topicId", "revisionId") REFERENCES "output_revisions"("topicId", "id")
        ON UPDATE CASCADE ON DELETE RESTRICT,
    -- The animated still is an asset of the same topic, never a foreign one.
    CONSTRAINT "motion_jobs_topicId_sourceAssetId_fkey"
        FOREIGN KEY ("topicId", "sourceAssetId") REFERENCES "media_assets"("topicId", "id")
        ON UPDATE CASCADE ON DELETE RESTRICT,
    -- A promoted clip is an asset of the job's own topic; null names nothing.
    CONSTRAINT "motion_jobs_topicId_assetId_fkey"
        FOREIGN KEY ("topicId", "assetId") REFERENCES "media_assets"("topicId", "id")
        ON UPDATE CASCADE ON DELETE RESTRICT
);

-- The jobs of a revision read oldest first by insertion sequence.
CREATE UNIQUE INDEX "motion_jobs_seq_key" ON "motion_jobs"("seq");
CREATE INDEX "motion_jobs_state_seq_idx" ON "motion_jobs"("state", "seq");

-- One *live* job per revision and beat: a queued or running attempt holds the
-- beat, and only a terminal or interrupted job releases it for a fresh
-- deliberate request under a new request id.
CREATE UNIQUE INDEX "motion_jobs_topicId_revisionId_beat_key"
    ON "motion_jobs"("topicId", "revisionId", "beat")
    WHERE "state" IN ('queued', 'running');

-- The private candidate clip of a job, kept apart from its status row so no
-- metadata read ever carries its bytes, with the documented decoded limit a
-- finish may store. The bytes move to the promoted asset on first use.
CREATE TABLE "motion_candidates" (
    "topicId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "bytes" BYTEA NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "motion_candidates_pkey" PRIMARY KEY ("jobId"),
    CONSTRAINT "motion_candidates_bytes_check"
        CHECK (octet_length("bytes") > 0 AND octet_length("bytes") <= 10485760),
    CONSTRAINT "motion_candidates_topicId_jobId_fkey"
        FOREIGN KEY ("topicId", "jobId") REFERENCES "motion_jobs"("topicId", "id")
        ON UPDATE CASCADE ON DELETE RESTRICT
);
