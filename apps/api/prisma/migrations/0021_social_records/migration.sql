-- Preserve the public board version. Only changed entities advance their revisions.
BEGIN;
LOCK TABLE "SocialBoard" IN ACCESS EXCLUSIVE MODE;

CREATE TABLE "SocialBrand" (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  created INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  data JSONB NOT NULL
);
INSERT INTO "SocialBrand" (id, revision, created, ordinal, data)
SELECT item #>> '{}', version, 0, ordinal, item
FROM "SocialBoard", LATERAL jsonb_array_elements(document->'brands') WITH ORDINALITY AS entries(item,ordinal)
WHERE "SocialBoard".id = 1;

CREATE TABLE "SocialAccount" (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  created INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  "parentId" TEXT NOT NULL REFERENCES "SocialBrand"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  data JSONB NOT NULL
);
CREATE INDEX "SocialAccount_parentId_idx" ON "SocialAccount"("parentId");
INSERT INTO "SocialAccount" (id, revision, created, ordinal, "parentId", data)
SELECT item->>'id', version, 0, ordinal, item->>'brand', item
FROM "SocialBoard", LATERAL jsonb_array_elements(document->'accounts') WITH ORDINALITY AS entries(item,ordinal)
WHERE "SocialBoard".id = 1;

CREATE TABLE "SocialGroup" (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  created INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  "parentId" TEXT NOT NULL REFERENCES "SocialBrand"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  data JSONB NOT NULL
);
CREATE INDEX "SocialGroup_parentId_idx" ON "SocialGroup"("parentId");
INSERT INTO "SocialGroup" (id, revision, created, ordinal, "parentId", data)
SELECT ordinal::text, version, 0, ordinal, item->>'brand', item
FROM "SocialBoard", LATERAL jsonb_array_elements(document->'groups') WITH ORDINALITY AS entries(item,ordinal)
WHERE "SocialBoard".id = 1;

CREATE TABLE "SocialPost" (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  created INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  "parentId" TEXT NOT NULL REFERENCES "SocialAccount"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  data JSONB NOT NULL
);
CREATE INDEX "SocialPost_parentId_idx" ON "SocialPost"("parentId");
INSERT INTO "SocialPost" (id, revision, created, ordinal, "parentId", data)
SELECT item->>'id', version, 0, ordinal, item->>'account', item - 'metrics' - 'history'
FROM "SocialBoard", LATERAL jsonb_array_elements(document->'posts') WITH ORDINALITY AS entries(item,ordinal)
WHERE "SocialBoard".id = 1;

CREATE TABLE "SocialMetric" (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  created INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  "parentId" TEXT NOT NULL REFERENCES "SocialPost"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  data JSONB NOT NULL
);
CREATE INDEX "SocialMetric_parentId_idx" ON "SocialMetric"("parentId");
INSERT INTO "SocialMetric" (id, revision, created, ordinal, "parentId", data)
SELECT (post->>'id') || ':' || (item->>'hours'), version, 0, ordinal, post->>'id', item
FROM "SocialBoard", LATERAL jsonb_array_elements(document->'posts') AS p(post),
     LATERAL jsonb_array_elements(post->'metrics') WITH ORDINALITY AS entries(item,ordinal)
WHERE "SocialBoard".id = 1;

CREATE TABLE "SocialEvent" (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  created INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  "parentId" TEXT NOT NULL REFERENCES "SocialPost"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  data JSONB NOT NULL
);
CREATE INDEX "SocialEvent_parentId_idx" ON "SocialEvent"("parentId");
INSERT INTO "SocialEvent" (id, revision, created, ordinal, "parentId", data)
SELECT (post->>'id') || ':' || ordinal::text, version, 0, ordinal, post->>'id', item
FROM "SocialBoard", LATERAL jsonb_array_elements(document->'posts') AS p(post),
     LATERAL jsonb_array_elements(post->'history') WITH ORDINALITY AS entries(item,ordinal)
WHERE "SocialBoard".id = 1;

CREATE TABLE "SocialConversation" (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  created INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  "parentId" TEXT NOT NULL REFERENCES "SocialAccount"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  data JSONB NOT NULL
);
CREATE INDEX "SocialConversation_parentId_idx" ON "SocialConversation"("parentId");
INSERT INTO "SocialConversation" (id, revision, created, ordinal, "parentId", data)
SELECT item->>'id', version, 0, ordinal, item->>'account', item
FROM "SocialBoard", LATERAL jsonb_array_elements(document->'inbox') WITH ORDINALITY AS entries(item,ordinal)
WHERE "SocialBoard".id = 1;

CREATE TABLE "SocialCharge" (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  created INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  data JSONB NOT NULL
);
INSERT INTO "SocialCharge" (id, revision, created, ordinal, data)
SELECT ordinal::text, version, 0, ordinal, item
FROM "SocialBoard", LATERAL jsonb_array_elements(document->'charges') WITH ORDINALITY AS entries(item,ordinal)
WHERE "SocialBoard".id = 1;

-- Abort instead of discarding a board written by an incompatible installation.
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM "SocialBoard" WHERE id <> 1 OR document->>'version' IS DISTINCT FROM version::text
   OR document - ARRAY['version','brands','accounts','groups','posts','inbox','charges'] <> '{}'::jsonb)
 THEN RAISE EXCEPTION 'Unexpected social board format'; END IF;
END $$;
INSERT INTO "SocialBoard"(id,version,document) VALUES(1,0,'{}') ON CONFLICT DO NOTHING;
ALTER TABLE "SocialBoard" DROP COLUMN document;
COMMIT;
