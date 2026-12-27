-- Image files (ADR-0022), after the independent review (AUD-425, AUD-426).
--
-- 1. A queued key that has an image row again is never deleted: the take
--    function drops such entries instead of handing them to the worker.
-- 2. Files with no row (a crash between storing a file and committing its
--    row, or files added after a backup that was then restored) are found by
--    the worker's daily sweep and queued here, only when no row has the key.

CREATE INDEX storage_deletions_key_idx ON storage_deletions (storage_key);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_storage_deletions_take(p_limit integer)
RETURNS TABLE (id bigint, storage_key text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Entries whose key belongs to a live image are dropped, never deleted.
  DELETE FROM storage_deletions s
  WHERE s.next_attempt_at <= now()
    AND EXISTS (SELECT 1 FROM images i WHERE i.storage_key = s.storage_key);

  RETURN QUERY
  UPDATE storage_deletions d
  SET attempts = d.attempts + 1, next_attempt_at = now() + interval '10 minutes'
  WHERE d.id IN (
    SELECT s.id FROM storage_deletions s
    WHERE s.next_attempt_at <= now()
    ORDER BY s.id
    LIMIT least(greatest(p_limit, 1), 1000)
    FOR UPDATE SKIP LOCKED
  )
  RETURNING d.id, d.storage_key;
END;
$$;
--> statement-breakpoint
-- Queues the given keys for deletion when no image row has them and they are
-- not queued already. Returns how many were queued. Keys of the wrong shape
-- are ignored.
CREATE FUNCTION app_storage_orphans_queue(p_keys text[])
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH queued AS (
    INSERT INTO storage_deletions (storage_key)
    SELECT DISTINCT k FROM unnest(p_keys[1:1000]) AS k
    WHERE k ~ '^[a-z0-9]{2}/[A-Za-z0-9]{32}[.](jpg|png|gif)$'
      AND NOT EXISTS (SELECT 1 FROM images i WHERE i.storage_key = k)
      AND NOT EXISTS (SELECT 1 FROM storage_deletions s WHERE s.storage_key = k)
    RETURNING 1
  )
  SELECT count(*)::integer FROM queued;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_storage_orphans_queue(text[]) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_storage_orphans_queue(text[]) TO mailora_app;
  END IF;
END
$$;
