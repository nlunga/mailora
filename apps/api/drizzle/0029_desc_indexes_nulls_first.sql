-- Slice 21b (load tests): every descending index was built DESC NULLS LAST,
-- while the queries say ORDER BY ... DESC, which PostgreSQL reads as NULLS
-- FIRST. The planner uses an index for an ordering only when the null order
-- matches too (even on NOT NULL columns), so each list sorted all of an
-- organisation's rows to return one page: 120 ms instead of 0.1 ms for the
-- first 50 of 120,000 contacts, and the cost grew with the organisation.
--
-- Rebuilt as plain DESC (NULLS FIRST). The migrator runs every pending
-- migration in one transaction and every lock is held until it commits, so the
-- new indexes are built first under temporary names (each build blocks writes
-- to its table, not reads), and the old ones are dropped and the new ones
-- renamed only at the end, so reads are blocked only for that last moment.
-- If a lock is not granted within 10 s (a long transaction elsewhere), the
-- migration fails and changes nothing; run the update again at a quieter time.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE INDEX "api_keys_org_created_idx_v2" ON "api_keys" USING btree ("organisation_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "api_request_logs_org_idx_v2" ON "api_request_logs" USING btree ("organisation_id","id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "automation_runs_automation_idx_v2" ON "automation_runs" USING btree ("automation_id","id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "automations_org_updated_idx_v2" ON "automations" USING btree ("organisation_id","updated_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "billing_checkouts_org_idx_v2" ON "billing_checkouts" USING btree ("organisation_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "billing_invoices_org_idx_v2" ON "billing_invoices" USING btree ("organisation_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "campaign_test_sends_org_created_idx_v2" ON "campaign_test_sends" USING btree ("organisation_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "campaigns_org_updated_idx_v2" ON "campaigns" USING btree ("organisation_id","updated_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "contact_events_contact_idx_v2" ON "contact_events" USING btree ("organisation_id","contact_id","id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "contact_imports_org_created_idx_v2" ON "contact_imports" USING btree ("organisation_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "contacts_org_created_idx_v2" ON "contacts" USING btree ("organisation_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "email_design_versions_design_idx_v2" ON "email_design_versions" USING btree ("organisation_id","design_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "email_designs_org_updated_idx_v2" ON "email_designs" USING btree ("organisation_id","kind","updated_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "form_confirmations_contact_idx_v2" ON "form_confirmations" USING btree ("organisation_id","contact_id","audience_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "forms_org_updated_idx_v2" ON "forms" USING btree ("organisation_id","updated_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "webhook_deliveries_endpoint_idx_v2" ON "webhook_deliveries" USING btree ("endpoint_id","id" DESC NULLS FIRST);--> statement-breakpoint
DROP INDEX "api_keys_org_created_idx";--> statement-breakpoint
DROP INDEX "api_request_logs_org_idx";--> statement-breakpoint
DROP INDEX "automation_runs_automation_idx";--> statement-breakpoint
DROP INDEX "automations_org_updated_idx";--> statement-breakpoint
DROP INDEX "billing_checkouts_org_idx";--> statement-breakpoint
DROP INDEX "billing_invoices_org_idx";--> statement-breakpoint
DROP INDEX "campaign_test_sends_org_created_idx";--> statement-breakpoint
DROP INDEX "campaigns_org_updated_idx";--> statement-breakpoint
DROP INDEX "contact_events_contact_idx";--> statement-breakpoint
DROP INDEX "contact_imports_org_created_idx";--> statement-breakpoint
DROP INDEX "contacts_org_created_idx";--> statement-breakpoint
DROP INDEX "email_design_versions_design_idx";--> statement-breakpoint
DROP INDEX "email_designs_org_updated_idx";--> statement-breakpoint
DROP INDEX "form_confirmations_contact_idx";--> statement-breakpoint
DROP INDEX "forms_org_updated_idx";--> statement-breakpoint
DROP INDEX "webhook_deliveries_endpoint_idx";--> statement-breakpoint
ALTER INDEX "api_keys_org_created_idx_v2" RENAME TO "api_keys_org_created_idx";--> statement-breakpoint
ALTER INDEX "api_request_logs_org_idx_v2" RENAME TO "api_request_logs_org_idx";--> statement-breakpoint
ALTER INDEX "automation_runs_automation_idx_v2" RENAME TO "automation_runs_automation_idx";--> statement-breakpoint
ALTER INDEX "automations_org_updated_idx_v2" RENAME TO "automations_org_updated_idx";--> statement-breakpoint
ALTER INDEX "billing_checkouts_org_idx_v2" RENAME TO "billing_checkouts_org_idx";--> statement-breakpoint
ALTER INDEX "billing_invoices_org_idx_v2" RENAME TO "billing_invoices_org_idx";--> statement-breakpoint
ALTER INDEX "campaign_test_sends_org_created_idx_v2" RENAME TO "campaign_test_sends_org_created_idx";--> statement-breakpoint
ALTER INDEX "campaigns_org_updated_idx_v2" RENAME TO "campaigns_org_updated_idx";--> statement-breakpoint
ALTER INDEX "contact_events_contact_idx_v2" RENAME TO "contact_events_contact_idx";--> statement-breakpoint
ALTER INDEX "contact_imports_org_created_idx_v2" RENAME TO "contact_imports_org_created_idx";--> statement-breakpoint
ALTER INDEX "contacts_org_created_idx_v2" RENAME TO "contacts_org_created_idx";--> statement-breakpoint
ALTER INDEX "email_design_versions_design_idx_v2" RENAME TO "email_design_versions_design_idx";--> statement-breakpoint
ALTER INDEX "email_designs_org_updated_idx_v2" RENAME TO "email_designs_org_updated_idx";--> statement-breakpoint
ALTER INDEX "form_confirmations_contact_idx_v2" RENAME TO "form_confirmations_contact_idx";--> statement-breakpoint
ALTER INDEX "forms_org_updated_idx_v2" RENAME TO "forms_org_updated_idx";--> statement-breakpoint
ALTER INDEX "webhook_deliveries_endpoint_idx_v2" RENAME TO "webhook_deliveries_endpoint_idx";--> statement-breakpoint
SET LOCAL lock_timeout = DEFAULT;
