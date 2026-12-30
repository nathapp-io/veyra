ALTER TABLE "motion_jobs"
  DROP CONSTRAINT "motion_jobs_workflow_check",
  ADD CONSTRAINT "motion_jobs_workflow_check"
    CHECK ("workflow" IN ('wan22-i2v-v1', 'wan22-5b-shift5-v1', 'wan22-a14b-v1'));
