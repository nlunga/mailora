ALTER TABLE "sending_domains" ADD COLUMN "mail_from_domain" text;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "mail_from_mx" text;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "mail_from_status" text;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "mail_from_spf_found" boolean;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD CONSTRAINT "sending_domains_mail_from_status" CHECK ("sending_domains"."mail_from_status" is null or "sending_domains"."mail_from_status" in ('pending', 'verified'));