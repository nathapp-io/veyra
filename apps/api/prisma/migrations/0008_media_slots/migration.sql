-- Per-revision media selections. A slot key is (topic, revision, slot); the
-- composite foreign keys keep both the revision and the asset on the slot's
-- own topic. Nothing existing is rewritten; 0007 supplied the asset unique.

ALTER TABLE "output_revisions"
    ADD CONSTRAINT "output_revisions_topicId_id_key" UNIQUE ("topicId", "id");

CREATE TABLE "media_slots" (
    "topicId" UUID NOT NULL,
    "revisionId" UUID NOT NULL,
    "slot" TEXT NOT NULL CHECK ("slot" IN ('Hook', 'Setup', 'Change', 'Result', 'Takeaway', 'Audio')),
    "assetId" UUID NOT NULL,

    CONSTRAINT "media_slots_pkey" PRIMARY KEY ("topicId", "revisionId", "slot"),
    CONSTRAINT "media_slots_topicId_fkey"
        FOREIGN KEY ("topicId") REFERENCES "topics"("id")
        ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT "media_slots_revision_fkey"
        FOREIGN KEY ("topicId", "revisionId") REFERENCES "output_revisions"("topicId", "id")
        ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT "media_slots_asset_fkey"
        FOREIGN KEY ("topicId", "assetId") REFERENCES "media_assets"("topicId", "id")
        ON UPDATE CASCADE ON DELETE RESTRICT
);
