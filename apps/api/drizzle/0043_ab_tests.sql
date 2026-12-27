ALTER TABLE "campaign_recipients" DROP CONSTRAINT "campaign_recipients_status";--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "variant" smallint;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD COLUMN "ab_sample" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "ab_test" jsonb;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "ab_decide_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "ab_decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "ab_winner" smallint;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "ab_winner_by_person" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_variant" CHECK ("campaign_recipients"."variant" is null or "campaign_recipients"."variant" between 0 and 2);--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_status" CHECK ("campaign_recipients"."status" in ('pending', 'held', 'sending', 'sent', 'failed', 'skipped'));--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_ab_winner" CHECK ("campaigns"."ab_winner" is null or "campaigns"."ab_winner" between 0 and 2);