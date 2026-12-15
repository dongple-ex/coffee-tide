BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE public.work_agent_runs IN ACCESS EXCLUSIVE MODE;
DO $rollback$
BEGIN
  IF EXISTS (SELECT 1 FROM public.work_agent_runs
      WHERE scope->>'executionTarget' = 'device' AND status IN ('queued','claimed','running')) THEN
    RAISE EXCEPTION 'DEVICE_REQUESTS_PENDING';
  END IF;
END;
$rollback$;

DROP TRIGGER IF EXISTS work_keep_execution_target ON public.work_agent_runs;
DROP FUNCTION IF EXISTS work_private.keep_execution_target();
ALTER TABLE public.work_agent_runs
  DROP CONSTRAINT IF EXISTS work_runs_execution_target_check,
  DROP COLUMN IF EXISTS execution_target;

COMMIT;
