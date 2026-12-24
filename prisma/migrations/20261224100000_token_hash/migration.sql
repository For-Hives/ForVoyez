-- Step 1 of "keep only a hash of the API keys": add the hash and the preview of
-- each key, next to the key itself. Nothing is removed, so the previous version
-- of the app keeps working on this schema, and every existing key keeps working.
-- Can be run again without effect.
ALTER TABLE "Token" ADD COLUMN IF NOT EXISTS "jwtHash" TEXT;
ALTER TABLE "Token" ADD COLUMN IF NOT EXISTS "jwtPreview" TEXT;

-- No key is erased here: this only lets a later step do it.
ALTER TABLE "Token" ALTER COLUMN "jwt" DROP NOT NULL;

UPDATE "Token"
SET "jwtHash" = encode(sha256(convert_to("jwt", 'UTF8')), 'hex'),
    "jwtPreview" = left("jwt", 5) || '*****' || right("jwt", 5)
WHERE "jwtHash" IS NULL AND "jwt" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "Token_jwtHash_key" ON "Token"("jwtHash");
