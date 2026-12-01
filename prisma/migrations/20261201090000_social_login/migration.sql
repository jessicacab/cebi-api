-- Social login: outside accounts (Google, Facebook, TikTok, Instagram) that
-- log in to an existing Cebi account, and the short-lived attempts.

-- CreateEnum
CREATE TYPE "LoginProvider" AS ENUM ('GOOGLE', 'FACEBOOK', 'TIKTOK', 'INSTAGRAM');

-- CreateTable
CREATE TABLE "login_identities" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "provider" "LoginProvider" NOT NULL,
    "provider_account_id" TEXT NOT NULL,
    "label" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "login_identities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_login_attempts" (
    "id" UUID NOT NULL,
    "provider" "LoginProvider" NOT NULL,
    "user_id" UUID,
    "state_hash" TEXT NOT NULL,
    "code_challenge" TEXT NOT NULL,
    "redirect_url" TEXT NOT NULL,
    "code" TEXT,
    "ticket_hash" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_login_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "login_identities_provider_provider_account_id_key" ON "login_identities"("provider", "provider_account_id");

-- CreateIndex
CREATE UNIQUE INDEX "login_identities_user_id_provider_key" ON "login_identities"("user_id", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "social_login_attempts_state_hash_key" ON "social_login_attempts"("state_hash");

-- CreateIndex
CREATE UNIQUE INDEX "social_login_attempts_ticket_hash_key" ON "social_login_attempts"("ticket_hash");

-- CreateIndex
CREATE INDEX "social_login_attempts_expires_at_idx" ON "social_login_attempts"("expires_at");

-- AddForeignKey
ALTER TABLE "login_identities" ADD CONSTRAINT "login_identities_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_login_attempts" ADD CONSTRAINT "social_login_attempts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Only cebi-api reads these tables (see the onboarding migration).
ALTER TABLE "login_identities" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_login_attempts" ENABLE ROW LEVEL SECURITY;
