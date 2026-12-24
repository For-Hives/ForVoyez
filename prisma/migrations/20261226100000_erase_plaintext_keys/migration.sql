-- Step 2 of "keep only a hash of the API keys": erase the keys themselves.
-- Every key keeps working: the app finds it by its hash since step 1.
-- From here on, the app can go back to step 1, never to a version before it.
--
-- Can be run again without effect. It must be, once, after the deployment: the
-- container of step 1 can still write a full key until it stops. In the new one:
--   prisma db execute --file prisma/migrations/20261226100000_erase_plaintext_keys/migration.sql

-- Same formulas as src/helpers/apiKey.js.
UPDATE "Token"
SET "jwtHash" = COALESCE("jwtHash", encode(sha256(convert_to("jwt", 'UTF8')), 'hex')),
    "jwtPreview" = COALESCE("jwtPreview", left("jwt", 5) || '*****' || right("jwt", 5))
WHERE "jwt" IS NOT NULL AND ("jwtHash" IS NULL OR "jwtPreview" IS NULL);

-- Only where the hash is the right one: otherwise the key would be lost.
UPDATE "Token"
SET "jwt" = NULL
WHERE "jwt" IS NOT NULL
  AND "jwtHash" = encode(sha256(convert_to("jwt", 'UTF8')), 'hex');
