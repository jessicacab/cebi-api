-- Messages between a business and a creator: one conversation per pair,
-- opened when the creator asks to join one of the business's campaigns.

-- CreateEnum
CREATE TYPE "MessageKind" AS ENUM ('TEXT', 'PHOTO', 'EVENT');

-- CreateTable
CREATE TABLE "conversations" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "creator_id" UUID NOT NULL,
    "last_message_at" TIMESTAMP(3),
    "last_sender_id" UUID,
    "business_read_at" TIMESTAMP(3),
    "creator_read_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "messages" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "sender_id" UUID,
    "kind" "MessageKind" NOT NULL DEFAULT 'TEXT',
    "body" TEXT,
    "image_url" TEXT,
    "campaign_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "conversations_business_id_last_message_at_idx" ON "conversations"("business_id", "last_message_at");

-- CreateIndex
CREATE INDEX "conversations_creator_id_last_message_at_idx" ON "conversations"("creator_id", "last_message_at");

-- CreateIndex
CREATE UNIQUE INDEX "conversations_business_id_creator_id_key" ON "conversations"("business_id", "creator_id");

-- CreateIndex
CREATE INDEX "messages_conversation_id_created_at_idx" ON "messages"("conversation_id", "created_at");

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_creator_id_fkey" FOREIGN KEY ("creator_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill: creators who already asked to join get their chat, with the same
-- "asked to join" line new requests get. Marked read so old ones aren't new.
INSERT INTO "conversations" ("id", "business_id", "creator_id", "created_at")
SELECT gen_random_uuid(), c."business_id", a."creator_id", MIN(a."created_at")
FROM "campaign_applications" a
JOIN "campaigns" c ON c."id" = a."campaign_id"
GROUP BY c."business_id", a."creator_id";

INSERT INTO "messages" ("id", "conversation_id", "sender_id", "kind", "body", "campaign_id", "created_at")
SELECT gen_random_uuid(), v."id", a."creator_id", 'EVENT',
       COALESCE(u."name", 'A creator') || ' asked to join "' || c."title" || '"', c."id", a."created_at"
FROM "campaign_applications" a
JOIN "campaigns" c ON c."id" = a."campaign_id"
JOIN "users" u ON u."id" = a."creator_id"
JOIN "conversations" v ON v."business_id" = c."business_id" AND v."creator_id" = a."creator_id";

UPDATE "conversations" v
SET "last_message_at" = m."created_at",
    "last_sender_id" = m."sender_id",
    "business_read_at" = CURRENT_TIMESTAMP,
    "creator_read_at" = CURRENT_TIMESTAMP
FROM (
  SELECT DISTINCT ON ("conversation_id") "conversation_id", "created_at", "sender_id"
  FROM "messages"
  ORDER BY "conversation_id", "created_at" DESC
) m
WHERE m."conversation_id" = v."id";
