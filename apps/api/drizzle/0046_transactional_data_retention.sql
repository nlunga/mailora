-- Transactional emails (ADR-0028): a request's data is personal. When its
-- contact is deleted (the foreign key sets contact_id to null), the data of
-- messages not yet settled goes too, whichever way the contact was deleted.
CREATE OR REPLACE FUNCTION app_clear_recipient_data()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.contact_id IS NULL AND NEW.data IS NOT NULL THEN
    NEW.data := NULL;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_clear_recipient_data() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER campaign_recipients_clear_data
BEFORE UPDATE OF contact_id ON campaign_recipients
FOR EACH ROW
WHEN (NEW.contact_id IS NULL AND NEW.data IS NOT NULL)
EXECUTE FUNCTION app_clear_recipient_data();
