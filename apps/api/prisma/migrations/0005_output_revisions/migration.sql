-- Output revision storage: one append-only, numbered history per topic and
-- output kind. A revision keeps the exact frozen brief that supported it, so
-- the reference names the topic as well as the snapshot and can never link a
-- topic to another topic's snapshot. Earlier fixtures keep their brief rows and
-- need no revision rows: nothing existing is rewritten.

ALTER TABLE "brief_snapshots"
  ADD CONSTRAINT "brief_snapshots_topicId_id_key" UNIQUE ("topicId", "id");

CREATE TABLE "output_revisions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "topicId" UUID NOT NULL,
    "snapshotId" UUID NOT NULL,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('Post', 'Video')),
    "version" INTEGER NOT NULL CHECK ("version" >= 1),
    "text" TEXT NOT NULL,

    CONSTRAINT "output_revisions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "output_revisions_topicId_kind_version_key" UNIQUE ("topicId", "kind", "version"),
    CONSTRAINT "output_revisions_topicId_snapshotId_fkey"
        FOREIGN KEY ("topicId", "snapshotId") REFERENCES "brief_snapshots"("topicId", "id")
        ON UPDATE CASCADE ON DELETE RESTRICT
);
