-- One row while Telegram notices are on. Ids and opaque marks only.
CREATE TABLE "telegram_notices" (
  "id" INTEGER NOT NULL,
  "data" JSONB NOT NULL,
  CONSTRAINT "telegram_notices_pkey" PRIMARY KEY ("id")
);
