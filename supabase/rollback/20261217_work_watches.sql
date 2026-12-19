BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

UPDATE work_private.watch_gate SET enabled=false,generation=generation+1 WHERE singleton AND enabled;
WITH locked AS (
  SELECT l.user_id FROM public.work_agent_limits l
    WHERE EXISTS (SELECT 1 FROM public.work_agent_watches w WHERE w.user_id=l.user_id AND w.status='active')
    ORDER BY l.user_id FOR UPDATE
)
UPDATE public.work_agent_limits l SET revision=l.revision+1,updated_at=clock_timestamp()
FROM locked WHERE l.user_id=locked.user_id;
UPDATE public.work_agent_watches SET status='paused',revision=revision+1,gap=true,
  last_error='WATCH_DISABLED',updated_at=clock_timestamp()
  WHERE status='active';
NOTIFY pgrst, 'reload schema';
COMMIT;
