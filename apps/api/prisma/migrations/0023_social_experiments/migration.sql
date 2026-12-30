BEGIN;
CREATE TABLE "SocialExperiment" (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  created INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  "parentId" TEXT NOT NULL REFERENCES "SocialAccount"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  data JSONB NOT NULL
);
CREATE INDEX "SocialExperiment_parentId_idx" ON "SocialExperiment"("parentId");
COMMIT;
