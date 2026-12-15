BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION public.work_channel(text,jsonb);
DROP FUNCTION public.work_channel_share(public.work_channel_bindings);
DROP FUNCTION public.work_channel_sources(uuid,text);
DROP FUNCTION public.work_channel_tasks(uuid);
DROP TABLE public.work_channel_deliveries, public.work_channel_requests, public.work_device_limits, public.work_channel_bindings;
NOTIFY pgrst, 'reload schema';
COMMIT;
