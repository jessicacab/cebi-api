-- My projects can go out on Cebi (Watch) without a campaign (owner, 2026-12-03).
ALTER TABLE "studio_projects" ADD COLUMN "posted_at" TIMESTAMP(3);
CREATE INDEX "studio_projects_posted_at_idx" ON "studio_projects"("posted_at");
