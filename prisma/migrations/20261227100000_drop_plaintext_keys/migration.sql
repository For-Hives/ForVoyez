-- Step 3 of "keep only a hash of the API keys": drop the column that held them.
-- The app of step 2 does not know it, so both versions work on this schema.
-- From here on, the app can go back to step 2, never to a version before it.
--
-- Refuses to run while a full key is left: it would be lost. In that case, run
-- step 2 again, then this one (see the pull request).
DO $$
DECLARE
  remaining bigint;
BEGIN
  -- no key can be written between the check and the drop
  LOCK TABLE "Token" IN ACCESS EXCLUSIVE MODE;

  SELECT count(*) INTO remaining FROM "Token" WHERE "jwt" IS NOT NULL;
  IF remaining > 0 THEN
    RAISE EXCEPTION '% API key(s) still stored in full: column "jwt" not dropped', remaining;
  END IF;

  ALTER TABLE "Token" DROP COLUMN "jwt";
END
$$;
