BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
DROP FUNCTION IF EXISTS public.work_commit_local_card(uuid,bigint,jsonb,jsonb,jsonb,timestamptz);
NOTIFY pgrst, 'reload schema';
COMMIT;
