-- One recorded review of a ready cut, kept apart from the saved script
-- decision. The job key makes a job decided at most once; an absent row is an
-- undecided cut, so every existing job starts undecided and nothing existing is
-- rewritten. Approval carries no note or position; Changes requested carries
-- both, with a trimmed note inside the documented length and an integer
-- millisecond position from zero within the signed 32-bit range.

CREATE TABLE "preview_decisions" (
    "jobId" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "note" TEXT,
    "positionMs" INTEGER,

    CONSTRAINT "preview_decisions_pkey" PRIMARY KEY ("jobId"),
    CONSTRAINT "preview_decisions_status_check"
        CHECK ("status" IN ('Approved', 'Changes requested')),
    CONSTRAINT "preview_decisions_payload_check"
        CHECK (("status" = 'Approved'
                AND "note" IS NULL
                AND "positionMs" IS NULL)
            OR ("status" = 'Changes requested'
                AND "note" IS NOT NULL
                AND char_length("note") BETWEEN 1 AND 500
                AND "positionMs" IS NOT NULL
                AND "positionMs" >= 0)),
    CONSTRAINT "preview_decisions_jobId_fkey"
        FOREIGN KEY ("jobId") REFERENCES "preview_jobs"("id")
        ON UPDATE CASCADE ON DELETE RESTRICT
);
