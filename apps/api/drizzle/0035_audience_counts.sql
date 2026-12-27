-- AUD-337 (ADR-0021): audience counts kept, not counted on each call.
--
-- Counts are by effective state: the subscription status, or bounced /
-- suppressed when the contact's address is. Triggers only APPEND to
-- audience_count_changes: no counter row is locked by a write, so imports,
-- bulk actions, bounces and automations never wait for or deadlock on each
-- other over counts. A job folds the changes into audience_counts every minute
-- (audience_counts_compact); the audience list reads both.
--
-- A membership trigger reads the contacts' email status after locking them
-- FOR SHARE in id order, so a concurrent change of status either waits for it
-- or is waited for, and each committed transaction adds exactly its own
-- change. The triggers' names sort after audience_memberships_touch_*, which
-- lock the same contacts first.
CREATE TABLE "audience_count_changes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audience_count_changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organisation_id" uuid NOT NULL,
	"audience_id" uuid NOT NULL,
	"state" text NOT NULL,
	"delta" bigint NOT NULL,
	CONSTRAINT "audience_count_changes_state_check" CHECK ("audience_count_changes"."state" in ('subscribed', 'pending', 'unsubscribed', 'bounced', 'suppressed'))
);
--> statement-breakpoint
CREATE TABLE "audience_counts" (
	"organisation_id" uuid NOT NULL,
	"audience_id" uuid NOT NULL,
	"state" text NOT NULL,
	"members" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "audience_counts_pkey" PRIMARY KEY("audience_id","state"),
	CONSTRAINT "audience_counts_state_check" CHECK ("audience_counts"."state" in ('subscribed', 'pending', 'unsubscribed', 'bounced', 'suppressed'))
);
--> statement-breakpoint
ALTER TABLE "audience_count_changes" ADD CONSTRAINT "audience_count_changes_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audience_counts" ADD CONSTRAINT "audience_counts_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audience_counts" ADD CONSTRAINT "audience_counts_audience_id_audiences_id_fk" FOREIGN KEY ("audience_id") REFERENCES "public"."audiences"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audience_count_changes_org_idx" ON "audience_count_changes" USING btree ("organisation_id");--> statement-breakpoint
CREATE INDEX "audience_counts_org_idx" ON "audience_counts" USING btree ("organisation_id");;--> statement-breakpoint
ALTER TABLE audience_counts ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE audience_counts FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY audience_counts_select ON audience_counts FOR SELECT USING (organisation_id = app_current_org_id());--> statement-breakpoint
ALTER TABLE audience_count_changes ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE audience_count_changes FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY audience_count_changes_select ON audience_count_changes FOR SELECT USING (organisation_id = app_current_org_id());--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    REVOKE ALL ON audience_counts, audience_count_changes FROM mailora_app;
    GRANT SELECT ON audience_counts, audience_count_changes TO mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
CREATE FUNCTION audience_counts_from_memberships()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    WITH c AS MATERIALIZED (
      SELECT organisation_id, id, email_status FROM contacts
      WHERE (organisation_id, id) IN (SELECT organisation_id, contact_id FROM new_rows)
      ORDER BY id FOR SHARE
    )
    INSERT INTO audience_count_changes (organisation_id, audience_id, state, delta)
    SELECT n.organisation_id, n.audience_id,
           CASE WHEN c.email_status = 'active' THEN n.status::text ELSE c.email_status::text END,
           count(*)
    FROM new_rows n JOIN c ON c.organisation_id = n.organisation_id AND c.id = n.contact_id
    GROUP BY 1, 2, 3;
  ELSIF TG_OP = 'DELETE' THEN
    -- Memberships of an audience being deleted are not counted: its counts
    -- go with it. A contact being deleted is no longer visible here; its
    -- memberships were taken off by its own BEFORE DELETE trigger.
    WITH o AS (
      SELECT r.* FROM old_rows r
      WHERE EXISTS (SELECT 1 FROM audiences a WHERE a.id = r.audience_id)
    ), c AS MATERIALIZED (
      SELECT organisation_id, id, email_status FROM contacts
      WHERE (organisation_id, id) IN (SELECT organisation_id, contact_id FROM o)
      ORDER BY id FOR SHARE
    )
    INSERT INTO audience_count_changes (organisation_id, audience_id, state, delta)
    SELECT o.organisation_id, o.audience_id,
           CASE WHEN c.email_status = 'active' THEN o.status::text ELSE c.email_status::text END,
           -count(*)
    FROM o JOIN c ON c.organisation_id = o.organisation_id AND c.id = o.contact_id
    GROUP BY 1, 2, 3;
  ELSE
    WITH d AS (
      SELECT organisation_id, audience_id, contact_id, status, 1 AS delta FROM new_rows
      UNION ALL
      SELECT organisation_id, audience_id, contact_id, status, -1 FROM old_rows
    ), c AS MATERIALIZED (
      SELECT organisation_id, id, email_status FROM contacts
      WHERE (organisation_id, id) IN (SELECT organisation_id, contact_id FROM d)
      ORDER BY id FOR SHARE
    )
    INSERT INTO audience_count_changes (organisation_id, audience_id, state, delta)
    SELECT d.organisation_id, d.audience_id,
           CASE WHEN c.email_status = 'active' THEN d.status::text ELSE c.email_status::text END,
           sum(d.delta)
    FROM d JOIN c ON c.organisation_id = d.organisation_id AND c.id = d.contact_id
    GROUP BY 1, 2, 3
    HAVING sum(d.delta) <> 0;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- A contact's email status changed (bounce, suppression, reactivation), or the
-- contact is about to be deleted (its memberships still exist then).
CREATE FUNCTION audience_counts_from_contact()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Deleting the organisation: its counts go with it.
    IF NOT EXISTS (SELECT 1 FROM organisations WHERE id = OLD.organisation_id) THEN
      RETURN OLD;
    END IF;
    INSERT INTO audience_count_changes (organisation_id, audience_id, state, delta)
    SELECT m.organisation_id, m.audience_id,
           CASE WHEN OLD.email_status = 'active' THEN m.status::text ELSE OLD.email_status::text END,
           -count(*)
    FROM audience_memberships m
    WHERE m.organisation_id = OLD.organisation_id AND m.contact_id = OLD.id
    GROUP BY 1, 2, 3;
    RETURN OLD;
  END IF;
  INSERT INTO audience_count_changes (organisation_id, audience_id, state, delta)
  SELECT m.organisation_id, m.audience_id, x.state, sum(x.delta)
  FROM audience_memberships m
  CROSS JOIN LATERAL (VALUES
    (CASE WHEN OLD.email_status = 'active' THEN m.status::text ELSE OLD.email_status::text END, -1),
    (CASE WHEN NEW.email_status = 'active' THEN m.status::text ELSE NEW.email_status::text END, 1)
  ) AS x(state, delta)
  WHERE m.organisation_id = NEW.organisation_id AND m.contact_id = NEW.id
  GROUP BY 1, 2, 3
  HAVING sum(x.delta) <> 0;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- Fold up to p_limit changes into the totals; returns how many were folded.
-- One fold or rebuild at a time (advisory lock); changes of audiences that
-- are gone are dropped.
CREATE FUNCTION audience_counts_compact(p_limit integer DEFAULT 100000)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  folded bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('mailora.audience_counts'));
  WITH moved AS (
    DELETE FROM audience_count_changes
    WHERE id IN (SELECT id FROM audience_count_changes ORDER BY id LIMIT p_limit)
    RETURNING organisation_id, audience_id, state, delta
  ), applied AS (
    INSERT INTO audience_counts AS t (organisation_id, audience_id, state, members)
    SELECT m.organisation_id, m.audience_id, m.state, sum(m.delta)
    FROM moved m
    JOIN audiences a ON a.id = m.audience_id AND a.organisation_id = m.organisation_id
    GROUP BY 1, 2, 3
    HAVING sum(m.delta) <> 0
    ORDER BY 2, 3
    ON CONFLICT (audience_id, state) DO UPDATE SET members = t.members + excluded.members
    RETURNING 1
  )
  SELECT count(*) INTO folded FROM moved;
  RETURN folded;
END
$$;
--> statement-breakpoint
-- Recount from the memberships (one organisation, or all with NULL), replacing
-- the totals and dropping the pending changes in one statement (one snapshot):
-- changes committed later are still applied on top. For repair; also the
-- backfill below. Run as the owner: npm run counts:rebuild -w @mailora/api.
CREATE FUNCTION audience_counts_rebuild(p_org uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('mailora.audience_counts'));
  WITH dropped AS (
    DELETE FROM audience_count_changes WHERE p_org IS NULL OR organisation_id = p_org
  ), live AS (
    SELECT m.audience_id,
           CASE WHEN c.email_status = 'active' THEN m.status::text ELSE c.email_status::text END AS state,
           count(*) AS n
    FROM audience_memberships m
    JOIN contacts c ON c.organisation_id = m.organisation_id AND c.id = m.contact_id
    WHERE p_org IS NULL OR m.organisation_id = p_org
    GROUP BY 1, 2
  )
  INSERT INTO audience_counts AS t (organisation_id, audience_id, state, members)
  SELECT a.organisation_id, a.id, s.state, coalesce(l.n, 0)
  FROM audiences a
  CROSS JOIN unnest(ARRAY['subscribed', 'pending', 'unsubscribed', 'bounced', 'suppressed']) AS s(state)
  LEFT JOIN live l ON l.audience_id = a.id AND l.state = s.state
  WHERE p_org IS NULL OR a.organisation_id = p_org
  ORDER BY a.id, s.state
  ON CONFLICT (audience_id, state) DO UPDATE SET members = excluded.members;
END
$$;
--> statement-breakpoint
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'audience_counts_from_memberships()',
    'audience_counts_from_contact()',
    'audience_counts_compact(integer)',
    'audience_counts_rebuild(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM mailora_app', f);
    END IF;
  END LOOP;
  -- The worker (application role) runs the fold; it only moves sums.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION audience_counts_compact(integer) TO mailora_app;
  END IF;
END
$$;
--> statement-breakpoint
CREATE TRIGGER audience_memberships_zcount_insert AFTER INSERT ON audience_memberships
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION audience_counts_from_memberships();--> statement-breakpoint
CREATE TRIGGER audience_memberships_zcount_update AFTER UPDATE ON audience_memberships
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION audience_counts_from_memberships();--> statement-breakpoint
CREATE TRIGGER audience_memberships_zcount_delete AFTER DELETE ON audience_memberships
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION audience_counts_from_memberships();--> statement-breakpoint
CREATE TRIGGER contacts_zcount_status AFTER UPDATE OF email_status ON contacts
  FOR EACH ROW WHEN (OLD.email_status IS DISTINCT FROM NEW.email_status)
  EXECUTE FUNCTION audience_counts_from_contact();--> statement-breakpoint
CREATE TRIGGER contacts_zcount_delete BEFORE DELETE ON contacts
  FOR EACH ROW EXECUTE FUNCTION audience_counts_from_contact();--> statement-breakpoint
SELECT audience_counts_rebuild(NULL);
