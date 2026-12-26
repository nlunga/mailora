/**
 * Test and end-to-end databases only: every new organisation gets an
 * unlimited (Enterprise, arranged by hand) plan, so suites written before
 * plan limits (ADR-0016) keep testing what they test. Billing tests remove
 * name their organisations `Free plan …` to start on Free like real ones.
 */
export const UNLIMITED_PLAN_SQL = `
CREATE OR REPLACE FUNCTION test_unlimited_plan() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.name LIKE 'Free plan%' THEN RETURN NULL; END IF;
  INSERT INTO organisation_subscriptions (organisation_id, plan_key, status, provider)
  VALUES (NEW.id, 'enterprise', 'active', 'manual')
  ON CONFLICT (organisation_id) DO NOTHING;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION test_unlimited_plan() FROM PUBLIC;
DROP TRIGGER IF EXISTS test_unlimited_plan ON organisations;
CREATE TRIGGER test_unlimited_plan AFTER INSERT ON organisations
  FOR EACH ROW EXECUTE FUNCTION test_unlimited_plan();
`;
