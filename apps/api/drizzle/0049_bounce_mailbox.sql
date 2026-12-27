ALTER TABLE "contacts" ADD COLUMN "soft_bounce_sent_at" timestamp with time zone;--> statement-breakpoint
-- Bounce reports read from a mailbox (ADR-0031) name the recipient row in the
-- signed bounce address. Like app_find_campaign_recipient, this runs before
-- the organisation is known, so it bypasses RLS; it returns ids only.
CREATE FUNCTION app_find_campaign_recipient_by_id(p_id bigint)
RETURNS TABLE (organisation_id uuid, campaign_id uuid, recipient_id bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT r.organisation_id, r.campaign_id, r.id
  FROM campaign_recipients r
  WHERE r.id = p_id
    AND r.sent_at IS NOT NULL
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_find_campaign_recipient_by_id(bigint) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_find_campaign_recipient_by_id(bigint) TO mailora_app;
  END IF;
END
$$;
