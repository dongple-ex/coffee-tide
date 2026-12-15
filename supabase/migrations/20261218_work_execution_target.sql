BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.work_agent_runs
  ADD COLUMN IF NOT EXISTS execution_target text GENERATED ALWAYS AS (
    CASE WHEN scope ? 'executionTarget' THEN scope->>'executionTarget' ELSE 'server' END
  ) STORED NOT NULL;

ALTER TABLE public.work_agent_runs
  DROP CONSTRAINT IF EXISTS work_runs_execution_target_check,
  ADD CONSTRAINT work_runs_execution_target_check CHECK (
    (execution_target = 'server' AND NOT (scope ?| ARRAY['deviceId','deviceGeneration','holdReason']))
    OR (execution_target = 'device'
      AND status IN ('queued','cancelled') AND prompt IS NULL AND grant_id IS NULL
      AND lease_id IS NULL AND lease_until IS NULL AND started_at IS NULL AND attempt = 0
      AND delivery IS NULL AND operation = 'create_document'
      AND (scope->>'holdReason') IS NOT DISTINCT FROM 'needs_user_confirmation'
      AND jsonb_typeof(scope->'deviceId') IS NOT DISTINCT FROM 'string'
      AND (scope->>'deviceId')::uuid IS NOT NULL
      AND jsonb_typeof(scope->'deviceGeneration') IS NOT DISTINCT FROM 'number'
      AND scope->>'deviceGeneration' ~ '^[1-9][0-9]{0,14}$')
  );

CREATE OR REPLACE FUNCTION work_private.keep_execution_target()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $guard$
BEGIN
  IF OLD.execution_target IS DISTINCT FROM
      (CASE WHEN NEW.scope ? 'executionTarget' THEN NEW.scope->>'executionTarget' ELSE 'server' END)
    OR (OLD.execution_target='device' AND (
      NEW.scope IS DISTINCT FROM OLD.scope OR NEW.request_id IS DISTINCT FROM OLD.request_id
      OR NEW.fingerprint IS DISTINCT FROM OLD.fingerprint OR NEW.task_id IS DISTINCT FROM OLD.task_id
      OR NEW.board_item_id IS DISTINCT FROM OLD.board_item_id OR NEW.agent_id IS DISTINCT FROM OLD.agent_id
      OR NEW.thread_id IS DISTINCT FROM OLD.thread_id OR (OLD.status='cancelled' AND NEW.status<>'cancelled')
    )) THEN
    RAISE check_violation USING MESSAGE='WORK_EXECUTION_TARGET_CHANGED';
  END IF;
  RETURN NEW;
END;
$guard$;
REVOKE ALL ON FUNCTION work_private.keep_execution_target() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER work_keep_execution_target
  BEFORE UPDATE ON public.work_agent_runs
  FOR EACH ROW EXECUTE FUNCTION work_private.keep_execution_target();

COMMIT;
