-- Archive membership is internal; existing rows remain active and retain seq.
ALTER TABLE "topics" ADD COLUMN "archived" BOOLEAN NOT NULL DEFAULT false;
