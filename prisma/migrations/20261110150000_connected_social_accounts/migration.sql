-- Creators connect their real accounts through Zernio. Typed-in (self-reported)
-- handles and follower counts are dropped: only connected accounts are kept.
DELETE FROM "creator_social_accounts";

-- AlterTable
ALTER TABLE "creator_profiles" ADD COLUMN     "zernio_profile_id" TEXT;

-- AlterTable
ALTER TABLE "creator_social_accounts" DROP COLUMN "created_at",
DROP COLUMN "verified",
ADD COLUMN     "connected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "needs_reconnection" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "profile_url" TEXT,
ADD COLUMN     "stats_updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "zernio_account_id" TEXT NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "creator_profiles_zernio_profile_id_key" ON "creator_profiles"("zernio_profile_id");

-- CreateIndex
CREATE UNIQUE INDEX "creator_social_accounts_zernio_account_id_key" ON "creator_social_accounts"("zernio_account_id");

