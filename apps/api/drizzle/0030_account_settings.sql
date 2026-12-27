-- Slice 22a (AUD-362): changing the account's email address. The new address
-- waits in users.pending_email until a link sent to it is confirmed (token
-- purpose email_change); only then does users.email change.
ALTER TYPE "public"."user_token_purpose" ADD VALUE 'email_change';--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "pending_email" text;--> statement-breakpoint
-- Column grants on users (migrations 0005 and 0027): a new column has none.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT SELECT (pending_email), UPDATE (pending_email) ON users TO mailora_app;
  END IF;
END
$$;
