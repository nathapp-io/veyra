-- Editorial decision storage: an optional one-to-one row keyed by the output
-- revision it reviews. A missing row means Draft, the decision stays outside
-- the immutable revision text, and the foreign key keeps a decision on an
-- existing revision. Existing revisions need no decision rows: nothing
-- existing is rewritten.

CREATE TABLE "editorial_decisions" (
    "revisionId" UUID NOT NULL,
    "status" TEXT NOT NULL CHECK ("status" IN ('In review', 'Approved', 'Changes requested')),
    "note" TEXT,

    CONSTRAINT "editorial_decisions_pkey" PRIMARY KEY ("revisionId"),
    CONSTRAINT "editorial_decisions_revisionId_fkey"
        FOREIGN KEY ("revisionId") REFERENCES "output_revisions"("id")
        ON UPDATE CASCADE ON DELETE RESTRICT
);
