CREATE TABLE "form_confirmation_limits" (
	"email_hash" text NOT NULL,
	"day" date NOT NULL,
	"sent" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "form_confirmation_limits_email_hash_day_pk" PRIMARY KEY("email_hash","day")
);
--> statement-breakpoint
-- Hand-written below (AUD-217). Not tenant data: an address hash and a count.
-- The app gets no privileges and no policies; only the functions below touch it.
ALTER TABLE form_confirmation_limits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE form_confirmation_limits FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    REVOKE ALL ON form_confirmation_limits FROM mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
-- Count one confirmation email for this address today; false (and nothing
-- counted) once it has had p_max today, from any organisation.
CREATE FUNCTION app_claim_form_confirmation(p_email_hash text, p_max integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  claimed integer;
BEGIN
  IF p_email_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN false;
  END IF;
  INSERT INTO form_confirmation_limits AS l (email_hash, day, sent)
  VALUES (p_email_hash, (now() AT TIME ZONE 'utc')::date, 1)
  ON CONFLICT (email_hash, day) DO UPDATE SET sent = l.sent + 1
    WHERE l.sent < greatest(p_max, 1)
  RETURNING sent INTO claimed;
  RETURN claimed IS NOT NULL;
END
$$;
--> statement-breakpoint
-- The hourly purge also clears earlier days' counts.
CREATE OR REPLACE FUNCTION app_purge_old_form_confirmations(p_batch integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  DELETE FROM form_confirmations
  WHERE id IN (
    SELECT id FROM form_confirmations
    WHERE expires_at < now() - interval '1 day'
       OR confirmed_at < now() - interval '1 day'
    LIMIT least(greatest(p_batch, 1), 10000)
  );
  GET DIAGNOSTICS deleted = ROW_COUNT;
  DELETE FROM form_confirmation_limits
  WHERE (email_hash, day) IN (
    SELECT email_hash, day FROM form_confirmation_limits
    WHERE day < (now() AT TIME ZONE 'utc')::date
    LIMIT least(greatest(p_batch, 1), 10000)
  );
  RETURN deleted;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_claim_form_confirmation(text, integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_claim_form_confirmation(text, integer) TO mailora_app;
  END IF;
END
$$;
