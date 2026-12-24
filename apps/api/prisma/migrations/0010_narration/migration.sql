-- Private narration auditions and per-beat choices. Each take freezes the saved
-- spoken line of one Video revision's beat at admission, so later script edits
-- never rewrite it. The whole lifecycle is created here: the queued row of
-- US-002 plus the lease, deadline and private recording bytes claim and finish
-- persist. A selection keeps one chosen take per revision and beat in its own
-- table, so it never overwrites the supplied Audio slot of media_slots.
-- Nothing existing is rewritten.

CREATE TABLE "narration_takes" (
    "id" UUID NOT NULL,
    "topicId" UUID NOT NULL,
    "revisionId" UUID NOT NULL,
    "beat" TEXT NOT NULL,
    "line" TEXT NOT NULL,
    "voice" TEXT NOT NULL,
    "seed" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "lease" UUID,
    "leaseExpiresAt" TIMESTAMPTZ,
    "audio" BYTEA,
    "queuedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "narration_takes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "narration_takes_beat_check"
        CHECK ("beat" IN ('Hook', 'Setup', 'Change', 'Result', 'Takeaway')),
    CONSTRAINT "narration_takes_voice_check"
        CHECK ("voice" IN ('River', 'Cedar')),
    CONSTRAINT "narration_takes_seed_check"
        CHECK ("seed" >= 0 AND "seed" <= 2147483647),
    CONSTRAINT "narration_takes_state_check"
        CHECK ("state" IN ('queued', 'running', 'ready', 'failed')),
    -- Ready is the only state anything can play, so it is the only state that
    -- carries bytes: a failed take stores none and no partial recording exists.
    CONSTRAINT "narration_takes_ready_audio_check"
        CHECK (("state" = 'ready') = ("audio" IS NOT NULL)),
    -- A running attempt always holds a lease and a deadline; nothing else does.
    CONSTRAINT "narration_takes_running_lease_check"
        CHECK (("state" = 'running') = ("lease" IS NOT NULL AND "leaseExpiresAt" IS NOT NULL)),
    -- The composite reference target that keeps a selection on its own topic.
    CONSTRAINT "narration_takes_topicId_id_key" UNIQUE ("topicId", "id"),
    CONSTRAINT "narration_takes_topicId_fkey"
        FOREIGN KEY ("topicId") REFERENCES "topics"("id")
        ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT "narration_takes_topicId_revisionId_fkey"
        FOREIGN KEY ("topicId", "revisionId") REFERENCES "output_revisions"("topicId", "id")
        ON UPDATE CASCADE ON DELETE RESTRICT
);

-- A view looks up one topic's takes of one beat; the line is never a key, so a
-- long saved line is not indexed.
CREATE INDEX "narration_takes_topicId_beat_state_idx"
    ON "narration_takes"("topicId", "beat", "state");

CREATE TABLE "narration_selections" (
    "topicId" UUID NOT NULL,
    "revisionId" UUID NOT NULL,
    "beat" TEXT NOT NULL,
    "takeId" UUID NOT NULL,

    -- One choice per revision and beat, enforced by the primary key.
    CONSTRAINT "narration_selections_pkey" PRIMARY KEY ("topicId", "revisionId", "beat"),
    CONSTRAINT "narration_selections_beat_check"
        CHECK ("beat" IN ('Hook', 'Setup', 'Change', 'Result', 'Takeaway')),
    CONSTRAINT "narration_selections_topicId_fkey"
        FOREIGN KEY ("topicId") REFERENCES "topics"("id")
        ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT "narration_selections_topicId_revisionId_fkey"
        FOREIGN KEY ("topicId", "revisionId") REFERENCES "output_revisions"("topicId", "id")
        ON UPDATE CASCADE ON DELETE RESTRICT,
    -- A revision only ever chooses a performance of its own topic.
    CONSTRAINT "narration_selections_topicId_takeId_fkey"
        FOREIGN KEY ("topicId", "takeId") REFERENCES "narration_takes"("topicId", "id")
        ON UPDATE CASCADE ON DELETE RESTRICT
);
