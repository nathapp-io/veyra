CREATE TABLE "brand_profiles" (
  "id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "nameKey" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "guide" JSONB NOT NULL,
  "seq" SERIAL NOT NULL,
  CONSTRAINT "brand_profiles_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "brand_profiles_nameKey_key" ON "brand_profiles"("nameKey");
CREATE UNIQUE INDEX "brand_profiles_seq_key" ON "brand_profiles"("seq");

-- Existing topics keep no brand.
ALTER TABLE "topics" ADD COLUMN "brandId" UUID;
CREATE INDEX "topics_brandId_idx" ON "topics"("brandId");
ALTER TABLE "topics" ADD CONSTRAINT "topics_brandId_fkey"
  FOREIGN KEY ("brandId") REFERENCES "brand_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
