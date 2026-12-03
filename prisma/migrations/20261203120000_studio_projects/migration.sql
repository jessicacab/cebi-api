-- My projects: Studio content made without a campaign (cebi-studio skill,
-- decision 11), and media jobs that belong to one.
-- AlterTable
ALTER TABLE "media_jobs" ADD COLUMN     "project_id" UUID;

-- CreateTable
CREATE TABLE "studio_projects" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "format" TEXT NOT NULL,
    "platform" "SocialPlatform",
    "title" TEXT NOT NULL,
    "about" TEXT NOT NULL,
    "content_url" TEXT,
    "original_url" TEXT,
    "ai_enhanced" BOOLEAN NOT NULL DEFAULT false,
    "caption" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "studio_projects_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "studio_projects_owner_id_updated_at_idx" ON "studio_projects"("owner_id", "updated_at");

-- AddForeignKey
ALTER TABLE "studio_projects" ADD CONSTRAINT "studio_projects_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Only cebi-api reads this table (see the onboarding migration).
ALTER TABLE "studio_projects" ENABLE ROW LEVEL SECURITY;
