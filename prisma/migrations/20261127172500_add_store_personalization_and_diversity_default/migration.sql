-- AlterTable
ALTER TABLE "Store"
ALTER COLUMN "diversity" SET DEFAULT 0.25,
ADD COLUMN IF NOT EXISTS "storeType" TEXT NOT NULL DEFAULT 'standard',
ADD COLUMN IF NOT EXISTS "excludePurchased" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN IF NOT EXISTS "recommendWeights" JSONB;

-- Backfill existing stores using the old 0.0 default to the new 0.25 default
UPDATE "Store"
SET "diversity" = 0.25
WHERE "diversity" = 0;
