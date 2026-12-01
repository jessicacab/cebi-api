-- Posting approved pieces from Cebi (bundle.social) to the creator's connected account.

-- CreateEnum
CREATE TYPE "PiecePostStatus" AS ENUM ('SCHEDULED', 'PUBLISHING', 'POSTED', 'FAILED');

-- AlterTable
ALTER TABLE "creator_deliverables" ADD COLUMN     "post_checked_at" TIMESTAMP(3),
ADD COLUMN     "post_error" TEXT,
ADD COLUMN     "post_scheduled_for" TIMESTAMP(3),
ADD COLUMN     "post_status" "PiecePostStatus",
ADD COLUMN     "post_url" TEXT,
ADD COLUMN     "posted_at" TIMESTAMP(3),
ADD COLUMN     "provider_post_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "creator_deliverables_provider_post_id_key" ON "creator_deliverables"("provider_post_id");

