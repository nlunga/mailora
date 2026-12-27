-- Organisations holding a sealed value not under the current data key
-- (ADR-0034): ids only, in id order after p_after, for the worker's
-- maintenance.reseal job, which then reads and seals each one again under that
-- organisation's own tenant context. The prefix must be `v2.<key id>.`
-- (anything else is refused, so the function cannot be used to list every
-- organisation holding a secret); compared with left(), not LIKE, because key
-- ids are base64url and may contain `_`.
CREATE FUNCTION app_organisations_with_old_seals(p_current_prefix text, p_after uuid DEFAULT NULL)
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
REVOKE ALL ON FUNCTION app_organisations_with_old_seals(text, uuid) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mailora_app') THEN
    GRANT EXECUTE ON FUNCTION app_organisations_with_old_seals(text, uuid) TO mailora_app;
  END IF;
END
$$;
