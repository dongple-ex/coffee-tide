BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION public.work_commit_local_card(
  p_user uuid, p_revision bigint, p_items jsonb, p_changes jsonb, p_board jsonb, p_deadline timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET timezone = 'UTC'
AS $local_card$
DECLARE
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_code text := 'DOCUMENT_CHANGED';
  v_result jsonb;
  v_item jsonb;
  v_old jsonb;
  v_new jsonb := p_board #> '{attributes,workCanvas}';
  v_card jsonb := v_new->'cards'->-1;
  v_doc jsonb := v_card->'document';
  v_event jsonb := v_new->'events'->-1;
  v_saved jsonb;
BEGIN
  IF p_user IS NOT NULL AND p_revision IS NULL AND p_deadline IS NULL
    AND p_items = '[]'::jsonb AND p_changes = '[]'::jsonb AND p_board = '{"probe":1}'::jsonb
  THEN RETURN jsonb_build_object('cardSaveVersion',1); END IF;

  IF p_changes IS DISTINCT FROM '[]'::jsonb
    OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) NOT BETWEEN 2 AND 10
    OR jsonb_typeof(p_board) IS DISTINCT FROM 'object'
    OR p_board - ARRAY['id','version','attributes','cardId','documentId','agentId','agentRevision','bindingRevision','policyVersion'] <> '{}'::jsonb
    OR jsonb_typeof(p_board->'id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_board->'version') IS DISTINCT FROM 'number'
    OR coalesce(p_board->>'cardId','') !~ ('^pc-card:' || substr(v_uuid,2))
    OR p_board->>'documentId' IS DISTINCT FROM 'pc-doc:' || substr(p_board->>'cardId',9)
  THEN RAISE SQLSTATE 'P1019'; END IF;

  v_result := public.work_commit(p_user,p_revision,p_items,'[]'::jsonb,NULL,p_deadline);
  IF v_result->'ok' IS DISTINCT FROM 'true'::jsonb THEN
    v_code := coalesce(v_result->>'code','WRITE_FAILED');
    RAISE SQLSTATE 'P1019';
  END IF;

  SELECT value INTO STRICT v_item FROM jsonb_array_elements(p_items) WHERE value->'id' = p_board->'id';
  v_old := v_item #> '{attributes,workCanvas}';
  IF v_item->'version' IS DISTINCT FROM p_board->'version' OR v_item->>'deleted_at' IS NOT NULL
    OR v_item->>'source' IS DISTINCT FROM 'manual' OR v_item->>'item_type' IS DISTINCT FROM 'note'
    OR v_item->>'ai_policy' IS DISTINCT FROM 'disabled' OR v_item->>'privacy_scope' IS DISTINCT FROM 'cloud_private'
    OR jsonb_typeof(v_old->'taskId') IS DISTINCT FROM 'string'
    OR v_old->'taskId' IS DISTINCT FROM v_item->'source_ref' OR v_old->'schema' IS DISTINCT FROM '1'::jsonb
    OR jsonb_typeof(v_old->'cards') IS DISTINCT FROM 'array' OR jsonb_typeof(v_old->'events') IS DISTINCT FROM 'array'
    OR jsonb_typeof(v_old->'links') IS DISTINCT FROM 'array'
    OR ((p_board->'attributes') - 'workCanvas') IS DISTINCT FROM ((v_item->'attributes') - 'workCanvas')
    OR (v_new - ARRAY['cards','events','updatedAt']) IS DISTINCT FROM (v_old - ARRAY['cards','events','updatedAt'])
    OR v_new->'cards' IS DISTINCT FROM (v_old->'cards' || jsonb_build_array(v_card))
    OR v_new->'events' IS DISTINCT FROM (v_old->'events' || jsonb_build_array(v_event))
    OR NOT work_private.board_fits(v_new)
    OR jsonb_typeof(v_card) IS DISTINCT FROM 'object'
    OR v_card - ARRAY['id','kind','title','body','x','y','document'] <> '{}'::jsonb
    OR v_card->'id' IS DISTINCT FROM p_board->'cardId' OR v_card->>'kind' IS DISTINCT FROM 'document'
    OR v_card->>'body' IS DISTINCT FROM '' OR jsonb_typeof(v_card->'title') IS DISTINCT FROM 'string'
    OR jsonb_typeof(v_card->'x') IS DISTINCT FROM 'number' OR (v_card->>'x')::numeric < 0
    OR jsonb_typeof(v_card->'y') IS DISTINCT FROM 'number' OR (v_card->>'y')::numeric < 0
    OR jsonb_typeof(v_doc) IS DISTINCT FROM 'object'
    OR v_doc - ARRAY['id','title','content','type','createdAt','updatedAt'] <> '{}'::jsonb
    OR v_doc->'id' IS DISTINCT FROM p_board->'documentId' OR v_doc->>'type' IS DISTINCT FROM 'doc'
    OR v_doc->'title' IS DISTINCT FROM v_card->'title' OR jsonb_typeof(v_doc->'content') IS DISTINCT FROM 'string'
    OR v_doc->>'content' !~ '[^[:space:]]'
    OR jsonb_typeof(v_doc->'createdAt') IS DISTINCT FROM 'string'
    OR v_doc->'createdAt' IS DISTINCT FROM v_doc->'updatedAt' OR NOT isfinite((v_doc->>'createdAt')::timestamptz)
    OR jsonb_typeof(v_new->'updatedAt') IS DISTINCT FROM 'string' OR NOT isfinite((v_new->>'updatedAt')::timestamptz)
    OR coalesce(v_event->>'id','') !~ v_uuid
    OR v_event IS DISTINCT FROM jsonb_build_object('id',v_event->'id','at',v_new->'updatedAt',
      'label','카드 추가','cardId',p_board->'cardId','actor','user')
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_old->'events') e WHERE e->'id'=v_event->'id')
    OR EXISTS (
      SELECT 1 FROM public.unified_items i WHERE i.user_id=p_user AND i.attributes ? 'workCanvas' AND (
        i.attributes #> '{workCanvas,cards}' @> jsonb_build_array(jsonb_build_object('id',p_board->'cardId'))
        OR i.attributes #> '{workCanvas,cards}' @> jsonb_build_array(
          jsonb_build_object('document',jsonb_build_object('id',p_board->'documentId'))))
    )
  THEN RAISE SQLSTATE 'P1019'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) t
    JOIN public.work_agent_bindings b ON b.user_id=p_user AND b.task_id=t->>'id' AND b.board_item_id=p_board->>'id'
    JOIN public.work_agents a ON a.user_id=b.user_id AND a.agent_id=b.agent_id
    WHERE t->'id'=v_old->'taskId' AND t->>'item_type'='task' AND t->>'deleted_at' IS NULL
      AND t->>'ai_policy'='cloud_allowed' AND t->>'privacy_scope' IN ('cloud_private','external_allowed')
      AND NOT (t->'attributes' ? 'workCanvas') AND a.role='writer' AND a.status='active'
      AND b.status='active' AND b.permissions ? 'create_document'
      AND a.agent_id=p_board->>'agentId' AND to_jsonb(a.revision)=p_board->'agentRevision'
      AND to_jsonb(b.revision)=p_board->'bindingRevision' AND p_board->'policyVersion'='1'::jsonb
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_items) r
        WHERE r->>'id' NOT IN (b.task_id,b.board_item_id) AND NOT EXISTS (
          SELECT 1 FROM public.work_agent_sources s
          JOIN public.unified_items i ON i.user_id=s.user_id AND i.id=s.source_id
          WHERE s.user_id=p_user AND s.task_id=b.task_id AND s.agent_id=b.agent_id AND s.source_id=r->>'id'
            AND s.purpose IN ('reference','both') AND s.binding_revision=b.revision AND s.policy_version=1
            AND work_private.watch_source_ok(i) AND work_private.watch_linked(v_item->'attributes',i.id)
        )
      )
  ) THEN
    v_code := 'SOURCE_CHANGED';
    RAISE SQLSTATE 'P1019';
  END IF;

  UPDATE public.unified_items AS i
  SET attributes=p_board->'attributes',version=i.version+1,updated_at=clock_timestamp()
  WHERE i.user_id=p_user AND i.id=p_board->>'id' AND i.version=(p_board->>'version')::bigint AND i.deleted_at IS NULL
  RETURNING to_jsonb(i) INTO STRICT v_saved;
  IF p_deadline IS NOT NULL AND p_deadline <= clock_timestamp() THEN
    v_code := 'EXPIRED';
    RAISE SQLSTATE 'P1019';
  END IF;
  RETURN v_result || jsonb_build_object('board',v_saved);
EXCEPTION
  WHEN SQLSTATE 'P1019' OR data_exception OR integrity_constraint_violation OR no_data_found OR too_many_rows THEN
    RETURN jsonb_build_object('ok',false,'code',v_code);
END;
$local_card$;

REVOKE ALL ON FUNCTION public.work_commit_local_card(uuid,bigint,jsonb,jsonb,jsonb,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.work_commit_local_card(uuid,bigint,jsonb,jsonb,jsonb,timestamptz) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
