BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION public.work_commit(
  p_user uuid, p_revision bigint, p_items jsonb, p_changes jsonb, p_board jsonb,
  p_deadline timestamptz DEFAULT NULL
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' SET timezone = 'UTC'
AS $rpc$
  SELECT work_private.work_commit_v3(p_user,p_revision,p_items,p_changes,p_board,p_deadline,false);
$rpc$;
REVOKE ALL ON FUNCTION public.work_commit(uuid,bigint,jsonb,jsonb,jsonb,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.work_commit(uuid,bigint,jsonb,jsonb,jsonb,timestamptz) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
