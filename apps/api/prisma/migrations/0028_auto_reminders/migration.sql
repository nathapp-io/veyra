-- One row for each topic whose approved Post Veyra prepares for Social.
CREATE TABLE "topic_posts" (
  "topicId" UUID NOT NULL,
  "data" JSONB NOT NULL,
  CONSTRAINT "topic_posts_pkey" PRIMARY KEY ("topicId"),
  CONSTRAINT "topic_posts_topicId_fkey" FOREIGN KEY ("topicId") REFERENCES "topics"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
