ALTER TABLE "contacts" ADD COLUMN "soft_bounces" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "organisations" ADD COLUMN "soft_bounce_limit" smallint DEFAULT 3;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_soft_bounces_range" CHECK ("contacts"."soft_bounces" between 0 and 100);--> statement-breakpoint
ALTER TABLE "organisations" ADD CONSTRAINT "organisations_soft_bounce_limit" CHECK ("organisations"."soft_bounce_limit" is null or "organisations"."soft_bounce_limit" between 2 and 10);--> statement-breakpoint
-- The organisation's own deliverability setting (ADR-0030).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT UPDATE (soft_bounce_limit) ON organisations TO mailora_app;
  END IF;
END
$$;
