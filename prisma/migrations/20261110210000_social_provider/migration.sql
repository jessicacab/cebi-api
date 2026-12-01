-- Which service holds each creator's team (zernio or bundle). Teams made so far are bundle.social's.

-- AlterTable
ALTER TABLE "creator_profiles" ADD COLUMN     "social_provider" TEXT;

UPDATE "creator_profiles" SET "social_provider" = 'bundle' WHERE "social_team_id" IS NOT NULL;
