-- Scheduling metadata and immutable step bytes are stored apart, so lease
-- renewals, scope checks and runner polling never read or rewrite media.
ALTER TABLE "studio_runs" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'queued';
UPDATE "studio_runs" SET "status" = COALESCE("data"->>'status', 'queued');
CREATE INDEX "studio_runs_status_idx" ON "studio_runs"("status");
CREATE TABLE "studio_step_blobs" (
  "runId" UUID NOT NULL REFERENCES "studio_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "stepKey" TEXT NOT NULL,
  "inputs" TEXT,
  "result" TEXT,
  PRIMARY KEY ("runId", "stepKey")
);
