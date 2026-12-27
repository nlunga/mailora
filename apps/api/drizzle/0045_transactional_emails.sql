ALTER TABLE "api_keys" DROP CONSTRAINT "api_keys_scopes";--> statement-breakpoint
ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_kind";--> statement-breakpoint
DROP INDEX "campaign_recipients_campaign_contact_key";--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "transactional" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "data" jsonb;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "data_fields" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "campaign_recipients_idempotency_key" ON "campaign_recipients" USING btree ("campaign_id","idempotency_key") WHERE "campaign_recipients"."idempotency_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "campaign_recipients_campaign_contact_key" ON "campaign_recipients" USING btree ("campaign_id","contact_id") WHERE "campaign_recipients"."run_id" is null and not "campaign_recipients"."transactional";--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_scopes" CHECK (cardinality("api_keys"."scopes") between 1 and 5 and "api_keys"."scopes" <@ array['contacts:read','contacts:write','campaigns:read','events:write','transactional:send']::text[]);--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_data_size" CHECK ("campaign_recipients"."data" is null or octet_length("campaign_recipients"."data"::text) <= 65536);--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_data_fields" CHECK (cardinality("campaigns"."data_fields") <= 20);--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_kind" CHECK ("campaigns"."kind" in ('regular', 'automation', 'transactional'));