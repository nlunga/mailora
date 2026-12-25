CREATE INDEX "contacts_org_updated_idx" ON "contacts" USING btree ("organisation_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_endpoint_created_idx" ON "webhook_deliveries" USING btree ("endpoint_id","created_at");--> statement-breakpoint
-- AUD-239: subscription and tag changes count as changes to the contact, so
-- API v1 `updatedSince` sees them whichever path made them (team, API, forms,
-- imports, automations, unsubscribe links). Statement-level triggers with
-- transition tables: one update per statement, not per row. They run as the
-- caller (no SECURITY DEFINER), so RLS still applies to the update.
CREATE FUNCTION app_touch_contacts_from_new() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE contacts c SET updated_at = now()
  FROM (SELECT DISTINCT organisation_id, contact_id FROM changed_rows) r
  WHERE c.organisation_id = r.organisation_id AND c.id = r.contact_id
    AND c.updated_at < now();
  RETURN NULL;
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_touch_contacts_from_new() FROM PUBLIC;--> statement-breakpoint
-- Removals touch the contact only while the audience or tag still exists:
-- deleting a whole audience or tag (which the list endpoints show) would
-- otherwise rewrite every member's row inside that one request.
CREATE FUNCTION app_touch_contacts_from_removed_memberships() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE contacts c SET updated_at = now()
  FROM (SELECT DISTINCT r.organisation_id, r.contact_id FROM changed_rows r
        JOIN audiences a ON a.organisation_id = r.organisation_id AND a.id = r.audience_id) r
  WHERE c.organisation_id = r.organisation_id AND c.id = r.contact_id
    AND c.updated_at < now();
  RETURN NULL;
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_touch_contacts_from_removed_memberships() FROM PUBLIC;--> statement-breakpoint
CREATE FUNCTION app_touch_contacts_from_removed_tags() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE contacts c SET updated_at = now()
  FROM (SELECT DISTINCT r.organisation_id, r.contact_id FROM changed_rows r
        JOIN tags t ON t.organisation_id = r.organisation_id AND t.id = r.tag_id) r
  WHERE c.organisation_id = r.organisation_id AND c.id = r.contact_id
    AND c.updated_at < now();
  RETURN NULL;
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_touch_contacts_from_removed_tags() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER audience_memberships_touch_insert AFTER INSERT ON audience_memberships
  REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION app_touch_contacts_from_new();--> statement-breakpoint
CREATE TRIGGER audience_memberships_touch_update AFTER UPDATE ON audience_memberships
  REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION app_touch_contacts_from_new();--> statement-breakpoint
CREATE TRIGGER audience_memberships_touch_delete AFTER DELETE ON audience_memberships
  REFERENCING OLD TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION app_touch_contacts_from_removed_memberships();--> statement-breakpoint
CREATE TRIGGER contact_tags_touch_insert AFTER INSERT ON contact_tags
  REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION app_touch_contacts_from_new();--> statement-breakpoint
CREATE TRIGGER contact_tags_touch_delete AFTER DELETE ON contact_tags
  REFERENCING OLD TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION app_touch_contacts_from_removed_tags();
--> statement-breakpoint
-- AUD-241: a delivery still pending after the retention period (only possible
-- if the worker was down for weeks, since retries end after about 33 hours)
-- is purged too, so no payload outlives retention.
CREATE OR REPLACE FUNCTION app_purge_integration_logs(p_days integer, p_batch integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  n integer;
  total integer := 0;
  cutoff timestamptz := now() - make_interval(days => greatest(p_days, 1));
BEGIN
  DELETE FROM api_request_logs WHERE id IN (
    SELECT id FROM api_request_logs WHERE occurred_at < cutoff
    LIMIT least(greatest(p_batch, 1), 10000));
  GET DIAGNOSTICS n = ROW_COUNT;
  total := total + n;
  DELETE FROM webhook_deliveries WHERE id IN (
    SELECT id FROM webhook_deliveries WHERE created_at < cutoff
    LIMIT least(greatest(p_batch, 1), 10000));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN total + n;
END
$$;
