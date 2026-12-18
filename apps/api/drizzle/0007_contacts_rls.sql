-- Row-level security for contacts and audiences (ADR-0003).
-- Every table is tenant-owned; contact_events is append-only for the app role.

ALTER TABLE audiences ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audiences FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE contacts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audience_memberships ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audience_memberships FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tags ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tags FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE contact_tags ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE contact_tags FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE custom_fields ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE custom_fields FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE contact_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE contact_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY audiences_select ON audiences FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY audiences_insert ON audiences FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY audiences_update ON audiences FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY audiences_delete ON audiences FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY contacts_select ON contacts FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY contacts_insert ON contacts FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY contacts_update ON contacts FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY contacts_delete ON contacts FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY audience_memberships_select ON audience_memberships FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY audience_memberships_insert ON audience_memberships FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY audience_memberships_update ON audience_memberships FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY audience_memberships_delete ON audience_memberships FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY tags_select ON tags FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY tags_insert ON tags FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY tags_update ON tags FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY tags_delete ON tags FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY contact_tags_select ON contact_tags FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY contact_tags_insert ON contact_tags FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY contact_tags_update ON contact_tags FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY contact_tags_delete ON contact_tags FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY custom_fields_select ON custom_fields FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY custom_fields_insert ON custom_fields FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY custom_fields_update ON custom_fields FOR UPDATE USING (organisation_id = app_current_org_id()) WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY custom_fields_delete ON custom_fields FOR DELETE USING (organisation_id = app_current_org_id());
--> statement-breakpoint
-- History is append-only: no UPDATE or DELETE policies (rows go only with their contact).
CREATE POLICY contact_events_select ON contact_events FOR SELECT USING (organisation_id = app_current_org_id());
--> statement-breakpoint
CREATE POLICY contact_events_insert ON contact_events FOR INSERT WITH CHECK (organisation_id = app_current_org_id());
--> statement-breakpoint
ALTER TABLE contacts ADD CONSTRAINT contacts_email_lowercase_check CHECK (email = lower(email));
--> statement-breakpoint
ALTER TABLE contacts ADD CONSTRAINT contacts_attributes_object_check CHECK (jsonb_typeof(attributes) = 'object');
--> statement-breakpoint
ALTER TABLE custom_fields ADD CONSTRAINT custom_fields_key_format_check CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$');
