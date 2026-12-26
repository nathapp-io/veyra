-- Transient private runs are deliberately absent from the portable backup format.
CREATE TABLE "studio_runs" (
  "id" UUID PRIMARY KEY,
  "topicId" UUID NOT NULL REFERENCES "topics"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "generation" INTEGER NOT NULL CHECK ("generation" > 0),
  "active" BOOLEAN NOT NULL,
  "data" JSONB NOT NULL CHECK (jsonb_typeof("data") = 'object'),
  UNIQUE ("topicId", "generation")
);
CREATE UNIQUE INDEX "studio_runs_one_active_topic" ON "studio_runs"("topicId") WHERE "active" = true;
CREATE TABLE "studio_requests" (
  "requestId" UUID PRIMARY KEY,
  "runId" UUID NOT NULL REFERENCES "studio_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "payload" TEXT NOT NULL,
  "receipt" JSONB NOT NULL CHECK (jsonb_typeof("receipt") = 'object')
);
