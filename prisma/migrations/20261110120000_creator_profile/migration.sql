-- Creator profile: social accounts per platform, first time a piece was sent,
-- and a Cebi handle for every creator.

-- CreateTable
CREATE TABLE "creator_social_accounts" (
    "user_id" UUID NOT NULL,
    "platform" "SocialPlatform" NOT NULL,
    "handle" TEXT,
    "followers" INTEGER,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "creator_social_accounts_pkey" PRIMARY KEY ("user_id","platform")
);

-- AddForeignKey
ALTER TABLE "creator_social_accounts" ADD CONSTRAINT "creator_social_accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "creator_profiles"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "creator_deliverables" ADD COLUMN     "first_submitted_at" TIMESTAMP(3);

-- Pieces already sent: the best we know is the last time.
UPDATE "creator_deliverables" SET "first_submitted_at" = "submitted_at" WHERE "submitted_at" IS NOT NULL;

-- Creators without a handle get one from their name (letters and numbers),
-- or "creator". Names that clash, or are already taken, get a short suffix.
WITH base AS (
  SELECT cp."user_id",
         CASE WHEN length(x.b) >= 2 THEN x.b ELSE 'creator' END AS b
  FROM "creator_profiles" cp
  JOIN "users" u ON u."id" = cp."user_id"
  CROSS JOIN LATERAL (SELECT left(regexp_replace(lower(coalesce(u."name", '')), '[^a-z0-9]', '', 'g'), 20) AS b) x
  WHERE cp."handle" IS NULL
), ranked AS (
  SELECT "user_id", b, row_number() OVER (PARTITION BY b ORDER BY "user_id") AS n FROM base
)
UPDATE "creator_profiles" cp
SET "handle" = CASE
  WHEN r.n = 1 AND NOT EXISTS (SELECT 1 FROM "creator_profiles" o WHERE o."handle" = r.b) THEN r.b
  ELSE r.b || substr(md5(r."user_id"::text), 1, 6)
END
FROM ranked r
WHERE cp."user_id" = r."user_id";
