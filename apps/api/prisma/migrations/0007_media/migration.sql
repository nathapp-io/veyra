-- Private topic media library: immutable imports kept with their decoded bytes
-- and the creator's rights attestation. Insertion order comes from "seq". The
-- (topicId, id) unique constraint is the reference target for later slots.
-- Nothing existing is rewritten.

CREATE TABLE "media_assets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "topicId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL CHECK ("mime" IN ('image/png', 'image/jpeg', 'audio/wav', 'video/mp4')),
    "size" INTEGER NOT NULL CHECK ("size" >= 0),
    "rights" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "seq" SERIAL UNIQUE NOT NULL,

    CONSTRAINT "media_assets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "media_assets_topicId_id_key" UNIQUE ("topicId", "id"),
    CONSTRAINT "media_assets_topicId_fkey"
        FOREIGN KEY ("topicId") REFERENCES "topics"("id")
        ON UPDATE CASCADE ON DELETE RESTRICT
);
