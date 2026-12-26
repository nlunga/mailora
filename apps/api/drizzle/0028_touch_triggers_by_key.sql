-- Slice 21b (load tests): the AUD-239 touch triggers joined their transition
-- table to contacts in one UPDATE. On a large import into a young table the
-- planner's statistics still described a small organisation, so it walked
-- every contact the organisation already had for each batch (a nested loop
-- with the transition table inside): 2.8 s per 500-row batch near 100,000
-- contacts, and the import's cost grew with the square of its size until
-- autovacuum caught up. Each function now updates the changed contacts one by
-- one through the primary key, which the planner picks whatever the
-- statistics say, so a batch costs the same at any organisation size.
-- Behaviour is unchanged: same rows, same condition, still as the caller
-- (no SECURITY DEFINER), so RLS applies. Rows are locked in key order, so two
-- statements touching the same contacts cannot deadlock on each other here.
CREATE OR REPLACE FUNCTION app_touch_contacts_from_new() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT DISTINCT organisation_id, contact_id FROM changed_rows
           ORDER BY organisation_id, contact_id LOOP
    UPDATE contacts SET updated_at = now()
    WHERE id = r.contact_id AND organisation_id = r.organisation_id AND updated_at < now();
  END LOOP;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_touch_contacts_from_removed_memberships() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT DISTINCT m.organisation_id, m.contact_id FROM changed_rows m
           JOIN audiences a ON a.organisation_id = m.organisation_id AND a.id = m.audience_id
           ORDER BY m.organisation_id, m.contact_id LOOP
    UPDATE contacts SET updated_at = now()
    WHERE id = r.contact_id AND organisation_id = r.organisation_id AND updated_at < now();
  END LOOP;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_touch_contacts_from_removed_tags() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT DISTINCT m.organisation_id, m.contact_id FROM changed_rows m
           JOIN tags t ON t.organisation_id = m.organisation_id AND t.id = m.tag_id
           ORDER BY m.organisation_id, m.contact_id LOOP
    UPDATE contacts SET updated_at = now()
    WHERE id = r.contact_id AND organisation_id = r.organisation_id AND updated_at < now();
  END LOOP;
  RETURN NULL;
END $$;
