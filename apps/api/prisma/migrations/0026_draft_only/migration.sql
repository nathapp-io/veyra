-- Standing consents. A brand without a row does nothing by itself.
CREATE TABLE "brand_automation" (
  "brandId" UUID NOT NULL,
  "data" JSONB NOT NULL,
  CONSTRAINT "brand_automation_pkey" PRIMARY KEY ("brandId"),
  CONSTRAINT "brand_automation_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "brand_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Topics the creator picked, for the brand they had then.
CREATE TABLE "topic_picks" (
  "topicId" UUID NOT NULL,
  "brandId" UUID NOT NULL,
  "seq" SERIAL NOT NULL,
  CONSTRAINT "topic_picks_pkey" PRIMARY KEY ("topicId"),
  CONSTRAINT "topic_picks_topicId_fkey" FOREIGN KEY ("topicId") REFERENCES "topics"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "topic_picks_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "brand_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "topic_picks_seq_key" ON "topic_picks"("seq");
CREATE INDEX "topic_picks_brandId_idx" ON "topic_picks"("brandId");
