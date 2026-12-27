ALTER TABLE "campaign_stats" ADD COLUMN "countries" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "email_events" ADD COLUMN "country" text;--> statement-breakpoint
-- NOT VALID: every existing row has no country, and validating would scan the
-- whole table under an exclusive lock (ADR-0033). New rows are checked.
ALTER TABLE "email_events" ADD CONSTRAINT "email_events_country" CHECK ("email_events"."country" is null or ("email_events"."country" ~ '^[A-Z]{2}$' and "email_events"."agent" = 'person')) NOT VALID;
--> statement-breakpoint
-- The recording function gains the country (ADR-0033) as an optional argument:
-- the eight-argument function is replaced in this same transaction, and the
-- previous release's eight-argument calls resolve to the new one through the
-- default, so opens and clicks keep being recorded while the API restarts and
-- after a rollback (expand-then-contract).
DROP FUNCTION app_record_email_event(uuid, uuid, bigint, text, smallint, text, text, text);
--> statement-breakpoint
-- Record an open or click from a tracking link (ADR-0012). Tracking requests
-- arrive without a tenant; the caller has verified the signed token, and the
-- recipient must belong to that organisation and campaign. Returns the link's
-- address for a click, '' for an open, and NULL when nothing matches. Opens
-- and clicks beyond the per-recipient caps are not recorded (a replayed link
-- cannot grow the tables without bound). A click also counts as an open:
-- clients that block images still open the email to click.
CREATE FUNCTION app_record_email_event(
  p_organisation_id uuid,
  p_campaign_id uuid,
  p_recipient_id bigint,
  p_kind text,
  p_link_idx smallint,
  p_agent text,
  p_client text,
  p_device text,
  p_country text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r record;
  v_url text := '';
  v_agent text := p_agent;
  v_person boolean;
  v_country text;
BEGIN
  IF p_kind NOT IN ('open', 'click') OR p_agent NOT IN ('person', 'privacy_proxy', 'scanner') THEN
    RETURN NULL;
  END IF;
  SELECT id, sent_at, open_count, click_count INTO r
  FROM campaign_recipients
  WHERE id = p_recipient_id
    AND organisation_id = p_organisation_id
    AND campaign_id = p_campaign_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF p_kind = 'click' THEN
    SELECT url INTO v_url FROM campaign_links
    WHERE organisation_id = p_organisation_id AND campaign_id = p_campaign_id AND idx = p_link_idx;
    IF v_url IS NULL THEN
      RETURN NULL;
    END IF;
    -- Following a link within seconds of sending is almost always a scanner.
    IF v_agent = 'person' AND r.sent_at IS NOT NULL AND now() - r.sent_at < interval '10 seconds' THEN
      v_agent := 'scanner';
    END IF;
    IF r.click_count >= 100 THEN
      RETURN v_url;
    END IF;
  ELSIF r.open_count >= 50 THEN
    RETURN '';
  END IF;
  v_person := v_agent = 'person';
  -- A person's country only (ADR-0033): never for proxies or scanners.
  v_country := CASE WHEN v_person AND p_country ~ '^[A-Z]{2}$' THEN p_country END;
  INSERT INTO email_events (organisation_id, campaign_id, recipient_id, kind, link_idx, agent, client, device, country)
  VALUES (
    p_organisation_id, p_campaign_id, p_recipient_id, p_kind,
    CASE WHEN p_kind = 'click' THEN p_link_idx END,
    v_agent, left(p_client, 32), left(p_device, 16), v_country
  );
  UPDATE campaign_recipients SET
    open_count = CASE WHEN p_kind = 'open' THEN open_count + 1 ELSE open_count END,
    opened_at = coalesce(opened_at, now()),
    human_opened_at = CASE WHEN v_person THEN coalesce(human_opened_at, now()) ELSE human_opened_at END,
    click_count = CASE WHEN p_kind = 'click' THEN click_count + 1 ELSE click_count END,
    clicked_at = CASE WHEN p_kind = 'click' THEN coalesce(clicked_at, now()) ELSE clicked_at END,
    human_clicked_at = CASE WHEN p_kind = 'click' AND v_person THEN coalesce(human_clicked_at, now()) ELSE human_clicked_at END
  WHERE id = p_recipient_id;
  INSERT INTO analytics_dirty (organisation_id, campaign_id)
  VALUES (p_organisation_id, p_campaign_id)
  ON CONFLICT (campaign_id) DO NOTHING;
  RETURN v_url;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_record_email_event(uuid, uuid, bigint, text, smallint, text, text, text, text) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_record_email_event(uuid, uuid, bigint, text, smallint, text, text, text, text) TO mailora_app;
  END IF;
END
$$;
