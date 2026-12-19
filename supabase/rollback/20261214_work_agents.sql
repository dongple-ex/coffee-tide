BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
REVOKE ALL ON FUNCTION public.work_commit(uuid, bigint, jsonb, jsonb, jsonb, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.work_agents, public.work_agent_bindings, public.work_agent_sources, public.work_agent_limits,
  public.work_input_grants, public.work_agent_runs, public.work_agent_outputs, public.work_request_receipts
  FROM PUBLIC, anon, authenticated, service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
