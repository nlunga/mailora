-- Absolute session lifetime (audit finding AUD-015).
-- Existing sessions get created_at + 30 days (the default SESSION_ABSOLUTE_TTL_DAYS),
-- never later than their current idle expiry would allow them to slide to.
-- Expand-only and backward compatible: older app versions ignore the column
-- (the temporary default keeps their INSERTs working during a rolling deploy).
ALTER TABLE "sessions" ADD COLUMN "absolute_expires_at" timestamp with time zone NOT NULL DEFAULT (now() + interval '30 days');
--> statement-breakpoint
UPDATE "sessions" SET "absolute_expires_at" = "created_at" + interval '30 days';
--> statement-breakpoint
CREATE INDEX "sessions_absolute_expires_idx" ON "sessions" USING btree ("absolute_expires_at");
