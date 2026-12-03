-- AI subscription plans (Free and Pro) and every AI use, so credits and
-- daily limits survive restarts (cebi-payments skill, "Subscription plans").

-- CreateEnum
CREATE TYPE "PlanTier" AS ENUM ('FREE', 'PRO');

-- CreateEnum
CREATE TYPE "PlanSource" AS ENUM ('APP_STORE', 'PLAY_STORE', 'ADMIN', 'OTHER');

-- CreateEnum
CREATE TYPE "AiAction" AS ENUM ('SUGGESTION', 'PLAN', 'CAPTION', 'SUBTITLES', 'ENHANCE', 'MOTION', 'CLIP');

-- CreateTable
CREATE TABLE "subscriptions" (
    "user_id" UUID NOT NULL,
    "tier" "PlanTier" NOT NULL,
    "source" "PlanSource" NOT NULL,
    "product_id" TEXT,
    "expires_at" TIMESTAMP(3),
    "will_renew" BOOLEAN NOT NULL DEFAULT true,
    "last_event_id" TEXT,
    "last_event_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "ai_uses" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "action" "AiAction" NOT NULL,
    "credits" INTEGER NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 1,
    "refunded_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_uses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_uses_user_id_created_at_idx" ON "ai_uses"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "ai_uses_created_at_idx" ON "ai_uses"("created_at");

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_uses" ADD CONSTRAINT "ai_uses_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Only cebi-api reads these tables (see the onboarding migration).
ALTER TABLE "subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_uses" ENABLE ROW LEVEL SECURITY;
