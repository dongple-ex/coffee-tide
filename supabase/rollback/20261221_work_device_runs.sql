BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
LOCK TABLE public.work_agent_runs IN ACCESS EXCLUSIVE MODE;

DO $rollback$
BEGIN
  IF EXISTS (SELECT 1 FROM public.work_agent_runs WHERE execution_target='device'
    AND NOT scope ? 'holdReason' AND status IN ('queued','claimed','running'))
  THEN RAISE EXCEPTION 'DEVICE_REQUESTS_PENDING'; END IF;
END;
$rollback$;

DROP TRIGGER work_check_device_run ON public.work_agent_runs;
DROP FUNCTION work_private.check_device_run();

ALTER TABLE public.work_agent_runs
  DROP CONSTRAINT work_runs_execution_target_check,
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
  ) NOT VALID;

DO $validate$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.work_agent_runs WHERE execution_target='device' AND NOT scope ? 'holdReason')
  THEN ALTER TABLE public.work_agent_runs VALIDATE CONSTRAINT work_runs_execution_target_check; END IF;
END;
$validate$;

CREATE OR REPLACE FUNCTION public.work_commit(
  p_user uuid,p_revision bigint,p_items jsonb,p_changes jsonb,p_board jsonb,p_deadline timestamptz DEFAULT NULL
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' SET timezone = 'UTC'
AS $rpc$
  SELECT work_private.work_commit_v4(p_user,p_revision,p_items,p_changes,p_board,p_deadline,
    (SELECT generation FROM work_private.watch_gate WHERE singleton));
$rpc$;
REVOKE ALL ON FUNCTION public.work_commit(uuid,bigint,jsonb,jsonb,jsonb,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.work_commit(uuid,bigint,jsonb,jsonb,jsonb,timestamptz) TO service_role;
COMMIT;
