BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.work_input_grants
  DROP CONSTRAINT work_input_grants_operation_check,
  ADD CONSTRAINT work_input_grants_operation_check CHECK (operation IN ('revise_document','create_document'));
ALTER TABLE public.work_agent_runs
  DROP CONSTRAINT work_agent_runs_operation_check,
  ADD CONSTRAINT work_agent_runs_operation_check CHECK (operation IN ('revise_document','create_document'));
ALTER TABLE public.work_agent_outputs
  DROP CONSTRAINT work_agent_outputs_kind_check,
  DROP CONSTRAINT work_agent_outputs_state_check,
  ADD CONSTRAINT work_agent_outputs_kind_check CHECK (kind IN ('proposal','document')),
  ADD CONSTRAINT work_agent_outputs_state_check CHECK (
    state IN ('pending','stale','revoked','expired')
    OR (kind = 'proposal' AND state IN ('accepted','dismissed'))
    OR (kind = 'document' AND state IN ('attached','needs_review'))
  );

CREATE SCHEMA IF NOT EXISTS work_private;
REVOKE ALL ON SCHEMA work_private FROM PUBLIC, anon, authenticated, service_role;
DO $move$
BEGIN
  IF to_regprocedure('work_private.work_commit_v1(uuid,bigint,jsonb,jsonb,jsonb,timestamptz)') IS NULL THEN
    ALTER FUNCTION public.work_commit(uuid, bigint, jsonb, jsonb, jsonb, timestamptz) SET SCHEMA work_private;
    ALTER FUNCTION work_private.work_commit(uuid, bigint, jsonb, jsonb, jsonb, timestamptz) RENAME TO work_commit_v1;
  END IF;
END;
$move$;
REVOKE ALL ON FUNCTION work_private.work_commit_v1(uuid, bigint, jsonb, jsonb, jsonb, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION work_private.board_fits(p_board jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path = ''
AS $size$
  SELECT CASE WHEN octet_length(p_board::text) <= 210000 THEN true ELSE
    octet_length(p_board::text) - coalesce(sum(
      CASE jsonb_typeof(node) WHEN 'array' THEN greatest(0, jsonb_array_length(node) - 1)
        ELSE greatest(0, 2 * (SELECT count(*) FROM jsonb_object_keys(node)) - 1) END
    ), 0) <= 210000 END
  FROM jsonb_path_query(p_board, 'strict $.** ? (@.type() == "object" || @.type() == "array")') AS t(node);
$size$;
REVOKE ALL ON FUNCTION work_private.board_fits(jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.work_commit(
  p_user uuid, p_revision bigint, p_items jsonb, p_changes jsonb, p_board jsonb,
  p_deadline timestamptz DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET timezone = 'UTC'
AS $attach$
DECLARE
  v_error text := 'DOCUMENT_CHANGED';
  v_id text := p_board->>'attachRunId';
  v_revision bigint;
  v_run public.work_agent_runs%ROWTYPE;
  v_output public.work_agent_outputs%ROWTYPE;
  v_after public.work_agent_outputs%ROWTYPE;
  v_write jsonb;
  v_receipt jsonb;
  v_item jsonb;
  v_old jsonb;
  v_new jsonb;
  v_card jsonb;
  v_doc jsonb;
  v_result jsonb;
  v_saved jsonb;
  v_deadline timestamptz;
BEGIN
  IF p_board IS NULL OR NOT (p_board ? 'attachRunId') THEN
    IF jsonb_typeof(p_changes) = 'array' AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_changes) c
      WHERE c->>'op' = 'put' AND (
        (c->>'table' = 'work_request_receipts' AND c #>> '{row,operation}' = 'attach')
        OR (c->>'table' = 'work_agent_outputs' AND c #>> '{row,state}' = 'attached'
          AND NOT EXISTS (
            SELECT 1 FROM public.work_agent_outputs o
            WHERE o.user_id = p_user AND o.run_id = c #>> '{row,run_id}' AND o.state = 'attached'
              AND o.applied_at = (c #>> '{row,applied_at}')::timestamptz
          ))
      )
    ) THEN
      RAISE SQLSTATE 'P1002';
    END IF;
    RETURN work_private.work_commit_v1(p_user, p_revision, p_items, p_changes, p_board, p_deadline);
  END IF;

  SELECT revision INTO STRICT v_revision FROM public.work_agent_limits WHERE user_id = p_user FOR UPDATE;
  IF v_revision IS DISTINCT FROM p_revision THEN
    RETURN jsonb_build_object('ok', false, 'code', 'REVISION_CHANGED');
  END IF;
  IF jsonb_typeof(p_board) IS DISTINCT FROM 'object'
      OR p_board - ARRAY['id','version','attributes','cardId','documentId','attachRunId'] <> '{}'::jsonb
      OR jsonb_typeof(p_board->'attachRunId') IS DISTINCT FROM 'string'
      OR p_board->>'cardId' IS DISTINCT FROM 'work-card:' || v_id
      OR p_board->>'documentId' IS DISTINCT FROM 'work-doc:' || v_id
      OR jsonb_typeof(p_changes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_changes) <> 2
      OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE SQLSTATE 'P1002';
  END IF;

  SELECT r.* INTO STRICT v_run FROM public.work_agent_runs r
  JOIN public.work_agent_bindings b USING (user_id, task_id, agent_id, board_item_id)
  JOIN public.work_agents a USING (user_id, agent_id)
  WHERE r.user_id = p_user AND r.run_id = v_id AND r.operation = 'create_document'
    AND r.status = 'succeeded' AND r.cancel_requested_at IS NULL AND r.board_item_id = p_board->>'id'
    AND r.scope->>'operation' = r.operation AND r.scope->>'taskId' = r.task_id
    AND r.scope->>'boardItemId' = r.board_item_id AND r.scope->>'agentId' = r.agent_id
    AND r.scope->'agentRevision' = to_jsonb(a.revision)
    AND r.scope #> '{expectedVersions,binding}' = to_jsonb(b.revision)
    AND jsonb_typeof(r.scope->'excerpts') = 'array'
    AND a.role = 'writer' AND a.status = 'active' AND b.status = 'active'
    AND b.permissions ? 'create_document';
  SELECT * INTO STRICT v_output FROM public.work_agent_outputs
  WHERE user_id = p_user AND run_id = v_id AND kind = 'document' AND state IN ('pending','needs_review')
    AND applied_at IS NULL AND decision_id IS NULL AND nullif(btrim(body), '') IS NOT NULL;
  v_deadline := least(p_deadline, v_output.expires_at);
  IF clock_timestamp() >= v_deadline THEN
    RETURN jsonb_build_object('ok', false, 'code', 'EXPIRED');
  END IF;

  SELECT value->'row' INTO STRICT v_write FROM jsonb_array_elements(p_changes)
  WHERE value->>'table' = 'work_agent_outputs' AND value->>'op' = 'put';
  SELECT * INTO v_after FROM jsonb_populate_record(NULL::public.work_agent_outputs, v_write);
  SELECT value #> '{row,receipt}' INTO STRICT v_receipt FROM jsonb_array_elements(p_changes)
  WHERE value->>'table' = 'work_request_receipts' AND value->>'op' = 'put'
    AND value #>> '{row,operation}' = 'attach' AND value #>> '{row,request_id}' = v_id
    AND value #>> '{row,target_id}' = v_id;
  IF v_after.state IS DISTINCT FROM 'attached'
      OR v_after.applied_at IS NULL OR v_after.applied_at >= v_output.expires_at
      OR (to_jsonb(v_after) - ARRAY['user_id','created_at','updated_at','state','applied_at'])
         IS DISTINCT FROM (to_jsonb(v_output) - ARRAY['user_id','created_at','updated_at','state','applied_at'])
      OR v_receipt->>'taskId' IS DISTINCT FROM v_run.task_id
      OR v_receipt->>'boardItemId' IS DISTINCT FROM v_run.board_item_id
      OR v_receipt->>'runId' IS DISTINCT FROM v_id
      OR v_receipt->'cardId' IS DISTINCT FROM p_board->'cardId'
      OR v_receipt->'documentId' IS DISTINCT FROM p_board->'documentId'
      OR v_receipt->'boardVersion' IS DISTINCT FROM to_jsonb((p_board->>'version')::bigint + 1)
      OR (v_receipt->>'attachedAt')::timestamptz IS DISTINCT FROM v_after.applied_at
      OR EXISTS (SELECT 1 FROM public.work_request_receipts
                 WHERE user_id = p_user AND operation = 'attach' AND request_id = v_id) THEN
    RAISE SQLSTATE 'P1002';
  END IF;

  SELECT value INTO STRICT v_item FROM jsonb_array_elements(p_items) WHERE value->>'id' = v_run.board_item_id;
  v_old := v_item #> '{attributes,workCanvas}';
  v_new := p_board #> '{attributes,workCanvas}';
  v_card := v_new->'cards'->-1;
  v_doc := v_card->'document';
  IF v_item->'version' IS DISTINCT FROM p_board->'version' OR v_item->>'deleted_at' IS NOT NULL
      OR v_item->>'source' IS DISTINCT FROM 'manual' OR v_item->>'item_type' IS DISTINCT FROM 'note'
      OR v_item->>'source_ref' IS DISTINCT FROM v_run.task_id
      OR v_item->>'ai_policy' IS DISTINCT FROM 'disabled' OR v_item->>'privacy_scope' IS DISTINCT FROM 'cloud_private'
      OR v_old->'schema' IS DISTINCT FROM '1'::jsonb OR v_old->>'taskId' IS DISTINCT FROM v_run.task_id
      OR jsonb_typeof(v_old->'createdAt') IS DISTINCT FROM 'string'
      OR jsonb_typeof(v_old->'cards') IS DISTINCT FROM 'array'
      OR jsonb_typeof(v_old->'links') IS DISTINCT FROM 'array'
      OR jsonb_typeof(v_old->'events') IS DISTINCT FROM 'array'
      OR ((p_board->'attributes') - 'workCanvas') IS DISTINCT FROM ((v_item->'attributes') - 'workCanvas')
      OR (v_old - ARRAY['cards','updatedAt']) IS DISTINCT FROM (v_new - ARRAY['cards','updatedAt'])
      OR jsonb_typeof(v_new->'updatedAt') IS DISTINCT FROM 'string'
      OR v_new->'updatedAt' IS DISTINCT FROM v_receipt->'attachedAt'
      OR v_new->'cards' IS DISTINCT FROM (v_old->'cards' || jsonb_build_array(v_card))
      OR NOT work_private.board_fits(v_new)
      OR v_card - ARRAY['id','kind','title','body','x','y','document'] <> '{}'::jsonb
      OR v_card->>'kind' IS DISTINCT FROM 'document' OR v_card->'id' IS DISTINCT FROM p_board->'cardId'
      OR v_card->>'body' IS DISTINCT FROM '' OR jsonb_typeof(v_card->'title') IS DISTINCT FROM 'string'
      OR jsonb_typeof(v_card->'x') IS DISTINCT FROM 'number' OR (v_card->>'x')::numeric < 0
      OR jsonb_typeof(v_card->'y') IS DISTINCT FROM 'number' OR (v_card->>'y')::numeric < 0
      OR v_doc - ARRAY['id','title','content','type','createdAt','updatedAt'] <> '{}'::jsonb
      OR v_doc->'id' IS DISTINCT FROM p_board->'documentId' OR v_doc->'title' IS DISTINCT FROM v_card->'title'
      OR v_doc->'content' IS DISTINCT FROM to_jsonb(v_output.body)
      OR coalesce(v_doc->>'type','') NOT IN ('doc','report','email','meeting_note','checklist','code')
      OR v_doc->'createdAt' IS DISTINCT FROM v_new->'updatedAt'
      OR v_doc->'updatedAt' IS DISTINCT FROM v_new->'updatedAt'
      OR EXISTS (
        SELECT 1 FROM public.unified_items i WHERE i.user_id = p_user AND i.attributes ? 'workCanvas'
        AND (i.attributes @> jsonb_build_object('workCanvas',jsonb_build_object('cards',
              jsonb_build_array(jsonb_build_object('id',p_board->'cardId'))))
          OR i.attributes @> jsonb_build_object('workCanvas',jsonb_build_object('cards',
              jsonb_build_array(jsonb_build_object('document',jsonb_build_object('id',p_board->'documentId'))))))
      ) THEN
    RAISE SQLSTATE 'P1002';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) t
    WHERE t->>'id' = v_run.task_id AND t->>'deleted_at' IS NULL AND t->>'item_type' = 'task'
      AND t->>'ai_policy' = 'cloud_allowed' AND t->>'privacy_scope' IN ('cloud_private','external_allowed')
      AND NOT (t->'attributes' ? 'workCanvas')
  ) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_run.scope->'excerpts') ref WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_items) i
      JOIN public.work_agent_sources s ON s.user_id = p_user AND s.task_id = v_run.task_id
        AND s.agent_id = v_run.agent_id AND s.source_id = i->>'id'
      WHERE i->>'id' = ref->>'id' AND i->'version' = ref->'revision' AND i->>'deleted_at' IS NULL
        AND i->>'item_type' IN ('document','reference','note') AND NOT (i->'attributes' ? 'workCanvas')
        AND i->>'ai_policy' = 'cloud_allowed' AND i->>'privacy_scope' IN ('cloud_private','external_allowed')
        AND s.purpose IN ('reference','both')
        AND to_jsonb(s.policy_version) = v_run.scope #> '{expectedVersions,policy}'
        AND to_jsonb(s.binding_revision) = v_run.scope #> '{expectedVersions,binding}'
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(v_old->'cards') card
          WHERE card->>'kind' = 'link' AND card->>'itemId' = s.source_id
            AND coalesce(card->'archived','false') = 'false'::jsonb
            AND NOT (card ?| ARRAY['asset','document'])
        )
    )
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SOURCE_CHANGED');
  END IF;

  v_result := work_private.work_commit_v1(p_user, p_revision, p_items, p_changes, NULL, v_deadline);
  IF v_result->'ok' IS DISTINCT FROM 'true'::jsonb THEN RETURN v_result; END IF;
  UPDATE public.unified_items AS i SET attributes = p_board->'attributes', version = version + 1, updated_at = clock_timestamp()
  WHERE user_id = p_user AND id = v_run.board_item_id AND version = (p_board->>'version')::bigint AND deleted_at IS NULL
  RETURNING to_jsonb(i) INTO STRICT v_saved;
  IF clock_timestamp() >= v_deadline THEN
    v_error := 'EXPIRED';
    RAISE SQLSTATE 'P1002';
  END IF;
  RETURN v_result || jsonb_build_object('board', v_saved);
EXCEPTION
  WHEN SQLSTATE 'P1002' OR data_exception OR integrity_constraint_violation OR no_data_found OR too_many_rows THEN
    RETURN jsonb_build_object('ok', false, 'code', v_error);
END;
$attach$;

REVOKE ALL ON FUNCTION public.work_commit(uuid, bigint, jsonb, jsonb, jsonb, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.work_commit(uuid, bigint, jsonb, jsonb, jsonb, timestamptz) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
