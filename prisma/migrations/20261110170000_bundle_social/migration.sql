-- Connected social accounts move from Zernio to bundle.social. Zernio ids
-- don't work there, so creators connect again; the columns get neutral names.
DELETE FROM "creator_social_accounts";
UPDATE "creator_profiles" SET "zernio_profile_id" = NULL;

-- RenameColumn
ALTER TABLE "creator_profiles" RENAME COLUMN "zernio_profile_id" TO "social_team_id";
ALTER TABLE "creator_social_accounts" RENAME COLUMN "zernio_account_id" TO "provider_account_id";

-- RenameIndex
ALTER INDEX "creator_profiles_zernio_profile_id_key" RENAME TO "creator_profiles_social_team_id_key";
ALTER INDEX "creator_social_accounts_zernio_account_id_key" RENAME TO "creator_social_accounts_provider_account_id_key";
