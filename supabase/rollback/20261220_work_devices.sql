BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE public.work_agent_devices IN ACCESS EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.work_agent_devices WHERE status='active' OR status='pending' AND expires_at>clock_timestamp())
    THEN RAISE EXCEPTION 'REVOKE_WORK_DEVICES_FIRST'; END IF;
END;
$guard$;
DROP FUNCTION public.work_device_identity(text,uuid,uuid,integer,text,text,timestamptz);
DROP TABLE public.work_device_challenges;
DROP TABLE public.work_agent_devices;
NOTIFY pgrst, 'reload schema';
COMMIT;
