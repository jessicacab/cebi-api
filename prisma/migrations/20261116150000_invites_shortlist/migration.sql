-- Find creators: businesses invite creators to live campaigns and save
-- creators to a shortlist.

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'CAMPAIGN_INVITE';

-- CreateTable
CREATE TABLE "campaign_invites" (
    "id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "creator_id" UUID NOT NULL,
    "message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_invites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shortlisted_creators" (
    "business_id" UUID NOT NULL,
    "creator_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shortlisted_creators_pkey" PRIMARY KEY ("business_id","creator_id")
);

-- CreateIndex
CREATE INDEX "campaign_invites_creator_id_idx" ON "campaign_invites"("creator_id");

-- CreateIndex
CREATE INDEX "campaign_invites_business_id_idx" ON "campaign_invites"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_invites_campaign_id_creator_id_key" ON "campaign_invites"("campaign_id", "creator_id");

-- AddForeignKey
ALTER TABLE "campaign_invites" ADD CONSTRAINT "campaign_invites_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_invites" ADD CONSTRAINT "campaign_invites_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_invites" ADD CONSTRAINT "campaign_invites_creator_id_fkey" FOREIGN KEY ("creator_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shortlisted_creators" ADD CONSTRAINT "shortlisted_creators_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shortlisted_creators" ADD CONSTRAINT "shortlisted_creators_creator_id_fkey" FOREIGN KEY ("creator_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

