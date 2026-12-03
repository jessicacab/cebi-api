-- My projects can be for several platforms (owner, 2026-12-03).
ALTER TABLE "studio_projects" ADD COLUMN "platforms" "SocialPlatform"[] DEFAULT ARRAY[]::"SocialPlatform"[];
UPDATE "studio_projects" SET "platforms" = ARRAY["platform"] WHERE "platform" IS NOT NULL;
ALTER TABLE "studio_projects" DROP COLUMN "platform";
