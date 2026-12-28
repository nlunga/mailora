ALTER TABLE "sending_domains" ADD COLUMN "tracking_host" text;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "tracking_status" text;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "tracking_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD CONSTRAINT "sending_domains_tracking" CHECK (("sending_domains"."tracking_host" is null) = ("sending_domains"."tracking_status" is null)
        and ("sending_domains"."tracking_host" is null) = ("sending_domains"."tracking_requested_at" is null)
        and ("sending_domains"."tracking_host" is null or "sending_domains"."tracking_host" ~ '^[a-z0-9.-]{3,253}$')
        and ("sending_domains"."tracking_status" is null or "sending_domains"."tracking_status" in
          ('unchecked', 'not_found', 'mismatch', 'awaiting_certificate', 'live', 'error')));--> statement-breakpoint
-- As in migration 0054, plus: a tracking domain (ADR-0037) that is not live yet
-- is checked hourly for its first week, so links move to it soon after its
-- record and certificate are in place. Same signature, so grants are kept.
CREATE OR REPLACE FUNCTION app_sending_domains_due(p_limit integer)
RETURNS TABLE (organisation_id uuid, domain_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT d.organisation_id, d.id
  FROM sending_domains d
  -- Ten minutes' slack: the sweep runs hourly, so a check finished a few
  -- seconds after the last sweep is still due at the next one.
  WHERE d.last_checked_at IS NULL
     OR d.last_checked_at < now() - interval '11 hours 50 minutes'
     OR (d.dkim_status <> 'verified'
         AND d.created_at > now() - interval '7 days'
         AND d.last_checked_at < now() - interval '50 minutes')
     OR (d.dkim_next_selector IS NOT NULL
         AND d.dkim_rotation_requested_at > now() - interval '7 days'
         AND d.last_checked_at < now() - interval '50 minutes')
     OR (d.tracking_status <> 'live'
         AND d.tracking_requested_at > now() - interval '7 days'
         AND d.last_checked_at < now() - interval '50 minutes')
  ORDER BY d.last_checked_at NULLS FIRST
  LIMIT least(greatest(p_limit, 1), 1000)
$$;
