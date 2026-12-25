-- How many times a worker has claimed each preview job. A job whose claims all
-- ended without a finish is failed after a fixed number of attempts, so it
-- cannot hold the front of the queue forever. Existing jobs start uncounted.

ALTER TABLE "preview_jobs"
    ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
    ADD CONSTRAINT "preview_jobs_attempts_check" CHECK ("attempts" >= 0);
