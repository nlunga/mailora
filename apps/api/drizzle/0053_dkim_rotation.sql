ALTER TABLE "sending_domains" ADD COLUMN "dkim_next_selector" text;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "dkim_next_public_key" text;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "dkim_next_private_key_enc" text;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "dkim_next_status" text;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "dkim_rotation_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "dkim_previous_selector" text;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "dkim_rotated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD CONSTRAINT "sending_domains_dkim_next" CHECK (("sending_domains"."dkim_next_selector" is null) = ("sending_domains"."dkim_next_public_key" is null)
        and ("sending_domains"."dkim_next_selector" is null) = ("sending_domains"."dkim_next_private_key_enc" is null)
        and ("sending_domains"."dkim_next_selector" is null) = ("sending_domains"."dkim_next_status" is null)
        and ("sending_domains"."dkim_next_selector" is null) = ("sending_domains"."dkim_rotation_requested_at" is null)
        and ("sending_domains"."dkim_next_selector" is null or ("sending_domains"."dkim_next_selector" ~ '^[a-z0-9-]{1,63}$'
          and "sending_domains"."dkim_next_selector" <> "sending_domains"."dkim_selector"))
        and ("sending_domains"."dkim_next_status" is null
          or "sending_domains"."dkim_next_status" in ('unchecked', 'not_found', 'mismatch', 'verified', 'error')));--> statement-breakpoint
ALTER TABLE "sending_domains" ADD CONSTRAINT "sending_domains_dkim_previous" CHECK (("sending_domains"."dkim_previous_selector" is null) = ("sending_domains"."dkim_rotated_at" is null));