BEGIN;
CREATE TABLE "SocialIdea" (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  created INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  "parentId" TEXT NOT NULL REFERENCES "SocialAccount"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  data JSONB NOT NULL
);
CREATE INDEX "SocialIdea_parentId_idx" ON "SocialIdea"("parentId");
COMMIT;
