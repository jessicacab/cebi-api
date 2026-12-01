-- An approved piece can go to several places: Cebi's Watch screen and any of
-- the creator's connected platforms. One row per destination in piece_posts
-- replaces the single post on creator_deliverables.

-- CreateEnum
CREATE TYPE "PostDestination" AS ENUM ('CEBI', 'TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'YOUTUBE');

-- CreateTable
CREATE TABLE "piece_posts" (
    "id" UUID NOT NULL,
    "piece_id" UUID NOT NULL,
    "destination" "PostDestination" NOT NULL,
    "status" "PiecePostStatus" NOT NULL,
    "scheduled_for" TIMESTAMP(3) NOT NULL,
    "provider_post_id" TEXT,
    "post_url" TEXT,
    "posted_at" TIMESTAMP(3),
    "error" TEXT,
    "checked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "piece_posts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "piece_posts_provider_post_id_key" ON "piece_posts"("provider_post_id");
CREATE INDEX "piece_posts_status_scheduled_for_idx" ON "piece_posts"("status", "scheduled_for");
CREATE UNIQUE INDEX "piece_posts_piece_id_destination_key" ON "piece_posts"("piece_id", "destination");

-- AddForeignKey
ALTER TABLE "piece_posts" ADD CONSTRAINT "piece_posts_piece_id_fkey" FOREIGN KEY ("piece_id") REFERENCES "creator_deliverables"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Posts made so far: the platform post, plus a Cebi row (they already showed in Watch).
INSERT INTO "piece_posts" ("id", "piece_id", "destination", "status", "scheduled_for", "provider_post_id", "post_url", "posted_at", "error", "checked_at", "updated_at")
SELECT gen_random_uuid(), "id", "platform"::text::"PostDestination", "post_status", "post_scheduled_for", "provider_post_id", "post_url", "posted_at", "post_error", "post_checked_at", now()
  FROM "creator_deliverables"
 WHERE "post_status" IS NOT NULL AND "platform" IS NOT NULL AND "post_scheduled_for" IS NOT NULL;

INSERT INTO "piece_posts" ("id", "piece_id", "destination", "status", "scheduled_for", "posted_at", "updated_at")
SELECT gen_random_uuid(), "id", 'CEBI', CASE WHEN "post_scheduled_for" <= now() THEN 'POSTED'::"PiecePostStatus" ELSE 'SCHEDULED'::"PiecePostStatus" END,
       "post_scheduled_for", CASE WHEN "post_scheduled_for" <= now() THEN "post_scheduled_for" END, now()
  FROM "creator_deliverables"
 WHERE "post_status" IN ('POSTED', 'PUBLISHING', 'SCHEDULED') AND "post_scheduled_for" IS NOT NULL;

-- DropIndex
DROP INDEX "creator_deliverables_provider_post_id_key";

-- AlterTable
ALTER TABLE "creator_deliverables" DROP COLUMN "post_checked_at",
DROP COLUMN "post_error",
DROP COLUMN "post_scheduled_for",
DROP COLUMN "post_status",
DROP COLUMN "post_url",
DROP COLUMN "posted_at",
DROP COLUMN "provider_post_id";
