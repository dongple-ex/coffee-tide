BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.work_agent_runs
  DROP CONSTRAINT work_runs_execution_target_check,
  ADD CONSTRAINT work_runs_execution_target_check CHECK ((
    (execution_target = 'server' AND NOT (scope ?| ARRAY['deviceId','deviceGeneration','holdReason']))
    OR (execution_target = 'device' AND prompt IS NULL AND grant_id IS NULL AND delivery IS NULL
      AND operation = 'create_document' AND jsonb_typeof(scope->'deviceId') = 'string'
      AND (scope->>'deviceId')::uuid IS NOT NULL AND jsonb_typeof(scope->'deviceGeneration') = 'number'
      AND scope->>'deviceGeneration' ~ '^[1-9][0-9]{0,14}$'
      AND (
        (scope->>'holdReason' = 'needs_user_confirmation' AND status IN ('queued','cancelled')
          AND lease_id IS NULL AND lease_until IS NULL AND started_at IS NULL AND attempt = 0)
        OR (NOT scope ? 'holdReason' AND scope->>'operation' = operation AND scope->>'taskId' = task_id
          AND scope->>'boardItemId' = board_item_id AND scope->>'agentId' = agent_id
          AND scope->>'executor' IN ('codex_cli','claude_cli') AND scope->>'channel' = 'web'
          AND scope->>'billingMode' = 'subscription' AND jsonb_typeof(scope->'confirmUnknownRemaining') = 'boolean'
          AND jsonb_typeof(scope->'billingRevision') = 'number' AND scope->>'billingRevision' ~ '^[1-9][0-9]{0,15}$'
          AND jsonb_typeof(scope->'accountGeneration') = 'number' AND scope->>'accountGeneration' ~ '^[1-9][0-9]{0,15}$'
          AND jsonb_typeof(scope->'bytes') = 'number' AND (scope->>'bytes')::int BETWEEN 1 AND 48000
          AND jsonb_typeof(scope->'model') = 'string' AND char_length(btrim(scope->>'model')) BETWEEN 1 AND 100
          AND scope->>'resultMode' = 'document' AND scope->>'preparedHash' ~ '^[0-9a-f]{64}$'
          AND scope->>'approvalHash' ~ '^[0-9a-f]{64}$' AND jsonb_typeof(scope->'deadlineAt') = 'string'
          AND attempt IN (0,1)
          AND CASE
            WHEN status='queued' THEN attempt=0 AND started_at IS NULL AND finished_at IS NULL
              AND lease_id IS NULL AND lease_until IS NULL AND cancel_requested_at IS NULL
            WHEN status IN ('claimed','running') THEN attempt=1 AND (started_at IS NOT NULL)=(status='running')
              AND lease_id::uuid IS NOT NULL AND lease_until IS NOT NULL AND finished_at IS NULL
            ELSE lease_id IS NULL AND lease_until IS NULL AND finished_at IS NOT NULL
              AND (status NOT IN ('succeeded','unknown') OR (attempt=1 AND started_at IS NOT NULL))
          END)
      ))
  ) IS TRUE) NOT VALID;

CREATE FUNCTION work_private.check_device_run()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' SET timezone = 'UTC'
AS $guard$
DECLARE
  v_now timestamptz;
  v_deadline timestamptz;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'queued' OR NEW.revision<>1 THEN RAISE check_violation; END IF;
  ELSE
    IF NEW.revision<>OLD.revision+1
      OR (OLD.status<>'queued' AND NEW.attempt<>OLD.attempt)
      OR (OLD.started_at IS NOT NULL AND NEW.started_at IS DISTINCT FROM OLD.started_at)
      OR (OLD.cancel_requested_at IS NOT NULL AND NEW.cancel_requested_at IS DISTINCT FROM OLD.cancel_requested_at)
      OR (NEW.lease_id IS NOT NULL AND OLD.lease_id IS NOT NULL AND NEW.lease_id<>OLD.lease_id)
      OR NOT (CASE OLD.status
        WHEN 'queued' THEN NEW.status IN ('claimed','cancelled','failed','discarded')
        WHEN 'claimed' THEN NEW.status IN ('running','cancelled','failed','discarded')
        WHEN 'running' THEN NEW.status IN ('running','succeeded','cancelled','failed','discarded','unknown')
        WHEN 'unknown' THEN NEW.status IN ('succeeded','discarded')
        WHEN 'succeeded' THEN NEW.status='succeeded' AND NEW.finished_at=OLD.finished_at
        ELSE false END)
    THEN RAISE check_violation; END IF;
    IF OLD.status='succeeded' OR NEW.status IN ('cancelled','failed','discarded','unknown')
      OR (OLD.status='running' AND NEW.status='running' AND OLD.cancel_requested_at IS NULL
        AND NEW.cancel_requested_at IS NOT NULL AND NEW.lease_until=OLD.lease_until)
    THEN RETURN NEW; END IF;
  END IF;

  IF NEW.cancel_requested_at IS NOT NULL THEN RAISE check_violation; END IF;
  PERFORM 1 FROM public.work_agent_devices
    WHERE user_id=NEW.user_id AND device_id=(NEW.scope->>'deviceId')::uuid
      AND generation=(NEW.scope->>'deviceGeneration')::integer AND status='active' FOR SHARE;
  IF NOT FOUND THEN RAISE check_violation; END IF;
  v_now := clock_timestamp();
  IF NEW.status IN ('queued','claimed') OR OLD.status='claimed' THEN
    v_deadline := (NEW.scope->>'deadlineAt')::timestamptz;
    IF v_deadline<=v_now OR v_deadline>NEW.created_at+interval '50 seconds' THEN RAISE check_violation; END IF;
  END IF;
  IF NEW.lease_until IS NOT NULL AND (NEW.lease_until<=v_now OR NEW.lease_until>v_now+interval '65 seconds')
    OR (OLD.lease_until IS NOT NULL AND OLD.lease_until<=v_now)
    OR (NEW.started_at IS NOT NULL AND (NOT isfinite(NEW.started_at) OR NEW.started_at>v_now+interval '5 seconds'
      OR NEW.started_at<v_now-interval '24 hours'))
  THEN RAISE check_violation; END IF;
  RETURN NEW;
END;
$guard$;
REVOKE ALL ON FUNCTION work_private.check_device_run() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER work_check_device_run
  AFTER INSERT OR UPDATE ON public.work_agent_runs
  FOR EACH ROW WHEN (NEW.execution_target='device' AND NOT NEW.scope ? 'holdReason')
  EXECUTE FUNCTION work_private.check_device_run();

CREATE OR REPLACE FUNCTION public.work_commit(
  p_user uuid,p_revision bigint,p_items jsonb,p_changes jsonb,p_board jsonb,p_deadline timestamptz DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET timezone = 'UTC'
AS $rpc$
DECLARE
  v_event jsonb;
  v_receipt jsonb;
  v_prior jsonb;
  v_run jsonb;
  v_kind text;
  v_id text;
BEGIN
  IF p_changes @> '[{"table":"work_request_receipts","op":"put","row":{"operation":"device_attempt"}}]' THEN
    PERFORM 1 FROM public.work_agent_limits WHERE user_id=p_user AND revision=p_revision FOR UPDATE;
    IF NOT FOUND THEN RAISE check_violation; END IF;
    SELECT value->'row' INTO STRICT v_event FROM jsonb_array_elements(p_changes)
      WHERE value->>'table'='work_request_receipts' AND value->>'op'='put'
        AND value #>> '{row,operation}'='device_attempt';
    v_id := v_event->>'request_id';
    v_receipt := v_event->'receipt';
    v_kind := v_receipt->>'lastEventStatus';
    SELECT value->'row' INTO STRICT v_run FROM jsonb_array_elements(p_changes)
      WHERE value->>'table'='work_agent_runs' AND value->>'op'='put'
        AND value #>> '{row,run_id}'=v_id AND value #>> '{row,scope,executionTarget}'='device';
    SELECT receipt INTO v_prior FROM public.work_request_receipts
      WHERE user_id=p_user AND operation='device_attempt' AND request_id=v_id;
    IF v_event->>'target_id' IS DISTINCT FROM v_id OR v_receipt->>'taskId' IS DISTINCT FROM v_run->>'task_id'
      OR v_receipt->'lastSeq' IS DISTINCT FROM v_event->'revision'
      OR v_receipt->'lastSeq' IS DISTINCT FROM to_jsonb(coalesce((v_prior->>'lastSeq')::bigint,0)+1)
      OR v_receipt->>'lastEventHash' IS DISTINCT FROM v_event->>'fingerprint'
      OR (v_receipt->>'attemptId')::uuid IS NULL
      OR (v_prior IS NOT NULL AND v_prior->'attemptId' IS DISTINCT FROM v_receipt->'attemptId')
      OR (v_run->>'lease_id' IS NOT NULL AND v_run->>'lease_id'<>v_receipt->>'attemptId')
      OR NOT coalesce(CASE v_kind
        WHEN 'claim' THEN v_prior IS NULL AND v_run->>'status'='claimed'
        WHEN 'start' THEN v_prior->>'lastEventStatus'='claim' AND v_run->>'status' IN ('running','cancelled')
        WHEN 'renew' THEN v_prior->>'lastEventStatus' IN ('start','renew')
          AND v_run->>'status' IN ('running','discarded','unknown')
        WHEN 'unknown' THEN v_prior->>'lastEventStatus' IN ('start','renew') AND v_run->>'status' IN ('unknown','discarded')
        WHEN 'result' THEN v_prior->>'lastEventStatus' IN ('start','renew','unknown')
          AND v_run->>'status' IN ('succeeded','discarded','cancelled','failed')
        ELSE false END,false)
    THEN RAISE check_violation; END IF;
    IF v_run->>'status'='succeeded' AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_changes) o WHERE o->>'table'='work_agent_outputs' AND o->>'op'='put'
        AND o #>> '{row,run_id}'=v_id AND o #>> '{row,kind}'='document' AND o #>> '{row,state}' IN ('pending','needs_review')
        AND o #>> '{row,provider}'=v_run #>> '{scope,executor}' AND nullif(btrim(o #>> '{row,body}'),'') IS NOT NULL
        AND octet_length(o #>> '{row,body}')<=210000
        AND encode(sha256(convert_to(o #>> '{row,body}','UTF8')),'hex')=v_receipt->>'resultHash'
    ) THEN RAISE check_violation; END IF;
  END IF;
  IF p_changes @> '[{"table":"work_agent_runs","op":"put","row":{"scope":{"executionTarget":"device"}}}]'
    AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_changes) c
      LEFT JOIN public.work_agent_runs r ON r.user_id=p_user AND r.run_id=c #>> '{row,run_id}'
      WHERE c->>'table'='work_agent_runs' AND c->>'op'='put' AND c #>> '{row,scope,executionTarget}'='device'
        AND c #>> '{row,run_id}' IS DISTINCT FROM v_id AND (
          (c #>> '{row,status}' IN ('claimed','running') AND c #>> '{row,cancel_requested_at}' IS NULL)
          OR (c #>> '{row,status}'='succeeded' AND r.status IS DISTINCT FROM 'succeeded'))
    ) THEN RAISE check_violation; END IF;

  RETURN work_private.work_commit_v4(p_user,p_revision,p_items,p_changes,p_board,p_deadline,
    (SELECT generation FROM work_private.watch_gate WHERE singleton));
EXCEPTION
  WHEN data_exception OR integrity_constraint_violation OR no_data_found OR too_many_rows THEN
    RETURN jsonb_build_object('ok',false,'code','REVISION_CHANGED');
END;
$rpc$;
REVOKE ALL ON FUNCTION public.work_commit(uuid,bigint,jsonb,jsonb,jsonb,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.work_commit(uuid,bigint,jsonb,jsonb,jsonb,timestamptz) TO service_role;
ALTER TABLE public.work_agent_runs VALIDATE CONSTRAINT work_runs_execution_target_check;
COMMIT;
