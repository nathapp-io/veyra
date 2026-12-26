-- Upgrade path for runs written before step bodies moved out of the metadata
-- aggregate. 0018 created the blob table; this moves any body still stored
-- inline into it BEFORE the aggregate is stripped, so previously completed
-- media and writing results stay readable instead of being lost on the next
-- metadata write.
INSERT INTO "studio_step_blobs" ("runId", "stepKey", "inputs", "result")
SELECT r."id",
       s.value->>'key',
       CASE WHEN jsonb_typeof(s.value->'inputs') IN ('object', 'array', 'string', 'number', 'boolean')
            THEN (s.value->'inputs')::text END,
       CASE WHEN jsonb_typeof(s.value->'result') IN ('object', 'array', 'string', 'number', 'boolean')
            THEN (s.value->'result')::text END
FROM "studio_runs" r
CROSS JOIN LATERAL jsonb_array_elements(COALESCE(r."data"->'steps', '[]'::jsonb)) AS s
WHERE jsonb_typeof(s.value) = 'object'
  AND jsonb_typeof(s.value->'key') = 'string'
  AND (COALESCE(jsonb_typeof(s.value->'inputs'), 'null') <> 'null'
    OR COALESCE(jsonb_typeof(s.value->'result'), 'null') <> 'null')
ON CONFLICT ("runId", "stepKey") DO NOTHING;

UPDATE "studio_runs" r
SET "data" = jsonb_set(r."data", '{steps}', (
  SELECT jsonb_agg(
    CASE WHEN jsonb_typeof(s.ordered) = 'object'
         THEN s.ordered || '{"inputs":null,"result":null}'::jsonb
         ELSE s.ordered END
    ORDER BY s.position)
  FROM jsonb_array_elements(r."data"->'steps') WITH ORDINALITY AS s(ordered, position)
))
WHERE jsonb_typeof(r."data"->'steps') = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(r."data"->'steps') AS e
    WHERE COALESCE(jsonb_typeof(e->'inputs'), 'null') <> 'null'
       OR COALESCE(jsonb_typeof(e->'result'), 'null') <> 'null'
  );

-- Indexed owner of each dispatched worker job, so renewing or finishing a
-- lease reads one index row and one run instead of every schedulable run.
CREATE TABLE "studio_jobs" (
  "jobId" TEXT NOT NULL,
  "runId" UUID NOT NULL REFERENCES "studio_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "stepKey" TEXT NOT NULL,
  PRIMARY KEY ("jobId")
);
CREATE INDEX "studio_jobs_runId_idx" ON "studio_jobs"("runId");

INSERT INTO "studio_jobs" ("jobId", "runId", "stepKey")
SELECT DISTINCT ON (s.value->>'jobId') s.value->>'jobId', r."id", s.value->>'key'
FROM "studio_runs" r
CROSS JOIN LATERAL jsonb_array_elements(COALESCE(r."data"->'steps', '[]'::jsonb)) AS s
WHERE jsonb_typeof(s.value) = 'object'
  AND jsonb_typeof(s.value->'jobId') = 'string'
  AND s.value->>'jobId' <> ''
  AND jsonb_typeof(s.value->'key') = 'string'
ORDER BY s.value->>'jobId'
ON CONFLICT ("jobId") DO NOTHING;
