-- DKIM key rotation (ADR-0035) adds a sealed column,
-- sending_domains.dkim_next_private_key_enc: the data key rotation's listing
-- function (migration 0052, ADR-0034) covers it too. Same signature, so its
-- grants are kept.
CREATE OR REPLACE FUNCTION app_organisations_with_old_seals(p_current_prefix text, p_after uuid DEFAULT NULL)
RETURNS SETOF uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_current_prefix IS NULL OR p_current_prefix !~ '^v2\.[A-Za-z0-9_-]{8}\.$' THEN
    RAISE EXCEPTION 'invalid key prefix' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT o.id FROM (
    SELECT organisation_id FROM sending_domains
    WHERE left(dkim_private_key_enc, 12) <> p_current_prefix
    UNION
    SELECT organisation_id FROM sending_domains
    WHERE dkim_next_private_key_enc IS NOT NULL
      AND left(dkim_next_private_key_enc, 12) <> p_current_prefix
    UNION
    SELECT organisation_id FROM automations
    WHERE webhook_secret_enc IS NOT NULL
      AND left(webhook_secret_enc, 12) <> p_current_prefix
    UNION
    SELECT organisation_id FROM webhook_endpoints
    WHERE left(secret_enc, 12) <> p_current_prefix
    UNION
    SELECT organisation_id FROM organisation_subscriptions
    WHERE provider_authorization_enc IS NOT NULL
      AND left(provider_authorization_enc, 12) <> p_current_prefix
  ) AS o(id)
  WHERE p_after IS NULL OR o.id > p_after
  ORDER BY o.id;
END
$$;
--> statement-breakpoint
-- Domains due a DNS check (migration 0016), now also hourly for the first
-- week of a DKIM key rotation (ADR-0035), so a published record is switched
-- to, or a failed switch tried again, within the hour. Same signature.
CREATE OR REPLACE FUNCTION app_sending_domains_due(p_limit integer)
RETURNS TABLE (organisation_id uuid, domain_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT d.organisation_id, d.id
  FROM sending_domains d
  -- Ten minutes' slack: the sweep runs hourly, so a check finished a few
  -- seconds after the last sweep is still due at the next one.
  WHERE d.last_checked_at IS NULL
     OR d.last_checked_at < now() - interval '11 hours 50 minutes'
     OR (d.dkim_status <> 'verified'
         AND d.created_at > now() - interval '7 days'
         AND d.last_checked_at < now() - interval '50 minutes')
     OR (d.dkim_next_selector IS NOT NULL
         AND d.dkim_rotation_requested_at > now() - interval '7 days'
         AND d.last_checked_at < now() - interval '50 minutes')
  ORDER BY d.last_checked_at NULLS FIRST
  LIMIT least(greatest(p_limit, 1), 1000)
$$;
