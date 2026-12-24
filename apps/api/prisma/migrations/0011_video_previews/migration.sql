-- Private video preview jobs, their request mappings and their artifacts. Each
-- job freezes the decoded VeyraStoryboard/1 board, the effective asset
-- references, the soundtrack and the renderer version at admission, so later
-- script edits, slot changes and narration choices never reach a queued or
-- running render. The whole lifecycle is created here: the queued row of US-002
-- plus the lease, deadline and artifact bytes claim, renew and finish persist.
-- The frozen ids were copied from validated media_slots and narration rows, so
-- the composite revision key alone keeps a job on its own topic, exactly as
-- render_jobs does. Nothing existing is rewritten.

CREATE TABLE "preview_jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "topicId" UUID NOT NULL,
    "revisionId" UUID NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "rendererVersion" INTEGER NOT NULL DEFAULT 1,
    "board" JSONB NOT NULL,
    "hookVisualId" UUID,
    "setupVisualId" UUID,
    "changeVisualId" UUID,
    "resultVisualId" UUID,
    "takeawayVisualId" UUID,
    "soundtrackKind" TEXT NOT NULL,
    "audioAssetId" UUID,
    "hookTakeId" UUID,
    "setupTakeId" UUID,
    "changeTakeId" UUID,
    "resultTakeId" UUID,
    "takeawayTakeId" UUID,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "error" TEXT,
    "lease" UUID,
    "leaseExpiresAt" TIMESTAMPTZ,
    "seq" SERIAL NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "preview_jobs_pkey" PRIMARY KEY ("id"),
    -- The composite reference targets for requests and artifacts.
    CONSTRAINT "preview_jobs_topicId_id_key" UNIQUE ("topicId", "id"),
    CONSTRAINT "preview_jobs_topicId_revisionId_id_key"
        UNIQUE ("topicId", "revisionId", "id"),
    CONSTRAINT "preview_jobs_rendererVersion_check"
        CHECK ("rendererVersion" >= 1),
    CONSTRAINT "preview_jobs_state_check"
        CHECK ("state" IN ('queued', 'running', 'ready', 'failed')),
    CONSTRAINT "preview_jobs_error_check"
        CHECK ("error" IS NULL OR "error" IN ('media', 'duration', 'limit', 'tooling', 'worker')),
    -- Only a failed job carries a reason: a queued, running or ready job never
    -- reports one, and a failed job always does.
    CONSTRAINT "preview_jobs_failed_check"
        CHECK (("state" = 'failed') = ("error" IS NOT NULL)),
    -- A running attempt always holds a lease and a deadline; nothing else does.
    CONSTRAINT "preview_jobs_running_lease_check"
        CHECK (("state" = 'running') = ("lease" IS NOT NULL AND "leaseExpiresAt" IS NOT NULL)),
    CONSTRAINT "preview_jobs_soundtrackKind_check"
        CHECK ("soundtrackKind" IN ('silent', 'wav', 'narration')),
    -- A supplied WAV names exactly one asset id, and no other mode names one.
    CONSTRAINT "preview_jobs_wav_audio_check"
        CHECK (("soundtrackKind" = 'wav') = ("audioAssetId" IS NOT NULL)),
    -- Narration names all five takes in beat order, and no other mode names any.
    CONSTRAINT "preview_jobs_narration_takes_check"
        CHECK (("soundtrackKind" = 'narration') = ("hookTakeId" IS NOT NULL
            AND "setupTakeId" IS NOT NULL
            AND "changeTakeId" IS NOT NULL
            AND "resultTakeId" IS NOT NULL
            AND "takeawayTakeId" IS NOT NULL)),
    -- The frozen board is always a board the shared decoder accepts.
    CONSTRAINT "preview_jobs_board_style_check"
        CHECK (("board"->>'style') IN ('Color', 'Simple', 'Documentary')),
    CONSTRAINT "preview_jobs_board_scenes_check"
        CHECK (jsonb_typeof("board"->'scenes') = 'array'
            AND jsonb_array_length("board"->'scenes') = 5),
    -- Color and Documentary render five confirmed visuals; only Simple may
    -- leave a beat empty, and no style is ever changed silently to another.
    CONSTRAINT "preview_jobs_visuals_required_check"
        CHECK (("board"->>'style') = 'Simple'
            OR ("hookVisualId" IS NOT NULL
                AND "setupVisualId" IS NOT NULL
                AND "changeVisualId" IS NOT NULL
                AND "resultVisualId" IS NOT NULL
                AND "takeawayVisualId" IS NOT NULL)),
    CONSTRAINT "preview_jobs_topicId_fkey"
        FOREIGN KEY ("topicId") REFERENCES "topics"("id")
        ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT "preview_jobs_topicId_revisionId_fkey"
        FOREIGN KEY ("topicId", "revisionId") REFERENCES "output_revisions"("topicId", "id")
        ON UPDATE CASCADE ON DELETE RESTRICT
);

-- The latest job of a revision is its highest insertion sequence, and a claim
-- picks the oldest row of a state.
CREATE UNIQUE INDEX "preview_jobs_seq_key" ON "preview_jobs"("seq");
CREATE INDEX "preview_jobs_topicId_revisionId_seq_idx"
    ON "preview_jobs"("topicId", "revisionId", "seq");
CREATE INDEX "preview_jobs_state_seq_idx" ON "preview_jobs"("state", "seq");

-- One *active* job per effective input: equivalent concurrent requests share
-- it. A job that reached a terminal state releases its key, so an explicit
-- retry of the same inputs under a new request id freezes a new job.
CREATE UNIQUE INDEX "preview_jobs_dedupeKey_key"
    ON "preview_jobs"("dedupeKey")
    WHERE "state" IN ('queued', 'running');

-- One row per accepted queue body. The primary key is the request id a creator
-- chose within one revision, so a replay is found before any current selection
-- is compared, and every request mapping of a shared job is kept.
CREATE TABLE "preview_requests" (
    "topicId" UUID NOT NULL,
    "revisionId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    -- The canonical key of the body this id answered: a changed body conflicts.
    "payloadKey" TEXT NOT NULL,
    "jobId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "preview_requests_pkey" PRIMARY KEY ("topicId", "revisionId", "requestId"),
    CONSTRAINT "preview_requests_topicId_fkey"
        FOREIGN KEY ("topicId") REFERENCES "topics"("id")
        ON UPDATE CASCADE ON DELETE RESTRICT,
    -- A mapping only ever answers a job of its own topic and revision.
    CONSTRAINT "preview_requests_job_fkey"
        FOREIGN KEY ("topicId", "revisionId", "jobId")
        REFERENCES "preview_jobs"("topicId", "revisionId", "id")
        ON UPDATE CASCADE ON DELETE RESTRICT
);

CREATE INDEX "preview_requests_jobId_idx" ON "preview_requests"("jobId");

-- The private bytes of a ready job, kept apart from its status row. One row per
-- artifact kind, each with the documented decoded limit a finish may store.
CREATE TABLE "preview_artifacts" (
    "topicId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "preview_artifacts_pkey" PRIMARY KEY ("jobId", "kind"),
    CONSTRAINT "preview_artifacts_kind_check"
        CHECK ("kind" IN ('video', 'captions')),
    -- An empty artifact is never stored, and neither is one over its limit:
    -- 64 MiB for the MP4 and 64 KiB for the WebVTT captions.
    CONSTRAINT "preview_artifacts_bytes_check"
        CHECK (octet_length("bytes") > 0
            AND (("kind" = 'video' AND octet_length("bytes") <= 67108864)
                OR ("kind" = 'captions' AND octet_length("bytes") <= 65536))),
    CONSTRAINT "preview_artifacts_job_fkey"
        FOREIGN KEY ("topicId", "jobId") REFERENCES "preview_jobs"("topicId", "id")
        ON UPDATE CASCADE ON DELETE RESTRICT
);
