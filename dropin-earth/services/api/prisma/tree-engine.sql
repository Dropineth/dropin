-- Apply with a migration owner. GRANT the service account USAGE on tree,
-- SELECT,INSERT on events, holds and cycles and INSERT on claims. No DDL or BYPASSRLS.
BEGIN;
CREATE SCHEMA IF NOT EXISTS tree;
REVOKE ALL ON SCHEMA tree FROM PUBLIC;
CREATE TABLE IF NOT EXISTS tree.events (
  organization_id text NOT NULL,
  project_id text NOT NULL,
  unit_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  request_id text NOT NULL,
  previous_root text NOT NULL CHECK (previous_root ~ '^[a-f0-9]{64}$'),
  event_root text NOT NULL UNIQUE CHECK (event_root ~ '^[a-f0-9]{64}$'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (unit_id, revision),
  UNIQUE (organization_id, project_id, request_id),
  UNIQUE (unit_id, previous_root),
  UNIQUE (organization_id, project_id, event_root)
);
CREATE INDEX IF NOT EXISTS tree_scope_stream ON tree.events(organization_id, project_id, unit_id, revision DESC);
CREATE INDEX IF NOT EXISTS tree_receipt ON tree.events((payload #>> '{action,receiptHash}'));
CREATE INDEX IF NOT EXISTS tree_payment ON tree.events((payload #>> '{action,paymentId}'));

-- Global uniqueness even when a conflict is invisible to the requesting tenant.
CREATE TABLE IF NOT EXISTS tree.claims (
  commitment text PRIMARY KEY CHECK (commitment ~ '^[a-f0-9]{64}$'),
  organization_id text NOT NULL,
  project_id text NOT NULL,
  event_root text NOT NULL,
  FOREIGN KEY (organization_id, project_id, event_root)
    REFERENCES tree.events(organization_id, project_id, event_root)
);
-- Refunds and disputes may arrive before the completed session event.
CREATE TABLE IF NOT EXISTS tree.holds (
  organization_id text NOT NULL,
  project_id text NOT NULL,
  event_id text PRIMARY KEY,
  payment_id text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
CREATE INDEX IF NOT EXISTS tree_hold_payment ON tree.holds(payment_id);
CREATE TABLE IF NOT EXISTS tree.cycles (
  organization_id text NOT NULL,
  project_id text NOT NULL,
  window_start timestamptz NOT NULL,
  report jsonb NOT NULL,
  report_root text NOT NULL CHECK (report_root ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (organization_id, project_id, window_start)
);
CREATE OR REPLACE FUNCTION tree.reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'TREE_APPEND_ONLY';
END;
$$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['events', 'claims', 'holds', 'cycles'] LOOP
    EXECUTE format('ALTER TABLE tree.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE tree.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS project_scope ON tree.%I', t);
    EXECUTE format('CREATE POLICY project_scope ON tree.%I USING (
      organization_id = current_setting(''app.organization_id'', true)
      AND project_id = current_setting(''tree.project_id'', true))', t);
    EXECUTE format('DROP TRIGGER IF EXISTS immutable ON tree.%I', t);
    EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON tree.%I
      FOR EACH STATEMENT EXECUTE FUNCTION tree.reject_change()', t);
  END LOOP;
END;
$$;
COMMIT;
