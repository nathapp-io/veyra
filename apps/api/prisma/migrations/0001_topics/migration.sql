-- Initial topic storage: public fields plus an internal increasing sequence
-- that drives the newest-first backlog order.

-- CreateTable
CREATE TABLE "topics" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "style" TEXT,
    "seq" SERIAL NOT NULL,

    CONSTRAINT "topics_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "topics_seq_key" ON "topics"("seq");
