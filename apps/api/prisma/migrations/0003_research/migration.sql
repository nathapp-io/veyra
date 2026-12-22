CREATE TABLE "research_sources" (
    "id" UUID PRIMARY KEY,
    "topicId" UUID NOT NULL REFERENCES "topics"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('url', 'citation')),
    "value" TEXT NOT NULL,
    "seq" SERIAL UNIQUE NOT NULL,
    UNIQUE ("topicId", "id")
);

CREATE TABLE "claims" (
    "id" UUID PRIMARY KEY,
    "topicId" UUID NOT NULL,
    "sourceId" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL CHECK ("status" IN ('open', 'verified', 'disputed')),
    "seq" SERIAL UNIQUE NOT NULL,
    FOREIGN KEY ("topicId", "sourceId") REFERENCES "research_sources"("topicId", "id")
        ON UPDATE CASCADE ON DELETE RESTRICT
);

CREATE INDEX "claims_topicId_sourceId_idx" ON "claims" ("topicId", "sourceId");
