BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION public.work_commit(
  p_user uuid, p_revision bigint, p_items jsonb, p_changes jsonb, p_board jsonb,
  p_deadline timestamptz DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET timezone = 'UTC'
AS $revision_only$
BEGIN
  IF p_board ? 'attachRunId' OR jsonb_typeof(p_changes) IS DISTINCT FROM 'array' OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_changes) c WHERE c->>'op' = 'put' AND (
      c #>> '{row,operation}' IN ('attach','create_document')
      OR c #>> '{row,kind}' = 'document' OR (c #> '{row,permissions}') ? 'create_document'
    )
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DOCUMENT_CHANGED');
  END IF;
  RETURN work_private.work_commit_v1(p_user, p_revision, p_items, p_changes, p_board, p_deadline);
END;
$revision_only$;
REVOKE ALL ON FUNCTION public.work_commit(uuid, bigint, jsonb, jsonb, jsonb, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.work_commit(uuid, bigint, jsonb, jsonb, jsonb, timestamptz) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
