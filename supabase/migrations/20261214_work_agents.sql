BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS public.work_agents (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  agent_id text NOT NULL CHECK (btrim(agent_id) <> '' AND length(agent_id) <= 240),
  name text NOT NULL CHECK (btrim(name) <> ''),
  role text NOT NULL CONSTRAINT work_agents_role_check CHECK (role IN ('writer')),
  executor text NOT NULL CONSTRAINT work_agents_executor_check CHECK (executor IN ('kanana')),
  status text NOT NULL CHECK (status IN ('active','paused')),
  revision bigint NOT NULL CHECK (revision > 0),
  persona_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, agent_id)
);
CREATE INDEX IF NOT EXISTS work_agents_role_status_idx ON public.work_agents (user_id, role, status, agent_id);

CREATE TABLE IF NOT EXISTS public.work_agent_bindings (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  task_id text NOT NULL,
  agent_id text NOT NULL,
  board_item_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('active','paused')),
  permissions jsonb NOT NULL CHECK (jsonb_typeof(permissions) = 'array'
    AND NOT jsonb_path_exists(permissions, '$[*] ? (@.type() != "string")')),
  revision bigint NOT NULL CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, task_id, agent_id),
  FOREIGN KEY (user_id, task_id) REFERENCES public.unified_items(user_id, id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, board_item_id) REFERENCES public.unified_items(user_id, id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, agent_id) REFERENCES public.work_agents(user_id, agent_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS work_agent_bindings_board_idx ON public.work_agent_bindings (user_id, board_item_id, task_id);
CREATE INDEX IF NOT EXISTS work_agent_bindings_agent_idx ON public.work_agent_bindings (user_id, agent_id, status, task_id);

CREATE TABLE IF NOT EXISTS public.work_agent_sources (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  task_id text NOT NULL,
  agent_id text NOT NULL,
  source_id text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('reference','origin','both')),
  policy_version bigint NOT NULL CHECK (policy_version > 0),
  binding_revision bigint NOT NULL CHECK (binding_revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, task_id, agent_id, source_id),
  FOREIGN KEY (user_id, task_id, agent_id) REFERENCES public.work_agent_bindings(user_id, task_id, agent_id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, source_id) REFERENCES public.unified_items(user_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS work_agent_sources_origin_idx ON public.work_agent_sources (user_id, source_id, task_id, agent_id);

CREATE TABLE IF NOT EXISTS public.work_agent_limits (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  queued_count integer NOT NULL DEFAULT 0 CHECK (queued_count BETWEEN 0 AND 5),
  active_run_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS public.work_input_grants (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  grant_id text NOT NULL CHECK (btrim(grant_id) <> '' AND length(grant_id) <= 160),
  request_id text NOT NULL CHECK (btrim(request_id) <> '' AND length(request_id) <= 160),
  operation text NOT NULL CONSTRAINT work_input_grants_operation_check CHECK (operation IN ('revise_document')),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  scope jsonb NOT NULL CHECK (jsonb_typeof(scope) = 'object'),
  task_id text GENERATED ALWAYS AS (scope->>'taskId') STORED NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, grant_id),
  UNIQUE (user_id, request_id),
  FOREIGN KEY (user_id, task_id) REFERENCES public.unified_items(user_id, id) ON DELETE CASCADE,
  CHECK (consumed_at IS NULL OR consumed_at < expires_at),
  CHECK (expires_at <= created_at + interval '5 minutes')
);
CREATE INDEX IF NOT EXISTS work_input_grants_task_idx ON public.work_input_grants (user_id, task_id, expires_at);
CREATE INDEX IF NOT EXISTS work_input_grants_expiry_idx ON public.work_input_grants (user_id, expires_at, grant_id);

CREATE TABLE IF NOT EXISTS public.work_agent_runs (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  run_id text NOT NULL CHECK (btrim(run_id) <> '' AND length(run_id) <= 160),
  task_id text NOT NULL,
  board_item_id text NOT NULL,
  agent_id text NOT NULL,
  thread_id text NOT NULL CHECK (btrim(thread_id) <> '' AND length(thread_id) <= 240),
  request_id text NOT NULL CHECK (btrim(request_id) <> '' AND length(request_id) <= 160),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  grant_id text,
  operation text NOT NULL CONSTRAINT work_agent_runs_operation_check CHECK (operation IN ('revise_document')),
  scope jsonb NOT NULL CHECK (jsonb_typeof(scope) = 'object'),
  prompt text,
  status text NOT NULL CONSTRAINT work_agent_runs_status_check
    CHECK (status IN ('queued','claimed','running','succeeded','cancelled','failed','discarded','unknown')),
  revision bigint NOT NULL CHECK (revision > 0),
  attempt integer NOT NULL CHECK (attempt >= 0),
  available_at timestamptz NOT NULL,
  lease_id text,
  lease_until timestamptz,
  started_at timestamptz,
  cancel_requested_at timestamptz,
  finished_at timestamptz,
  reason text,
  delivery jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, run_id),
  UNIQUE (user_id, request_id),
  UNIQUE (user_id, grant_id),
  FOREIGN KEY (user_id, task_id, agent_id) REFERENCES public.work_agent_bindings(user_id, task_id, agent_id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, board_item_id) REFERENCES public.unified_items(user_id, id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, grant_id) REFERENCES public.work_input_grants(user_id, grant_id) ON DELETE SET NULL (grant_id),
  CHECK (status IN ('queued','claimed','running') OR prompt IS NULL)
);
CREATE INDEX IF NOT EXISTS work_agent_runs_queue_idx ON public.work_agent_runs (user_id, status, available_at, created_at, run_id);
CREATE INDEX IF NOT EXISTS work_agent_runs_task_idx ON public.work_agent_runs (user_id, task_id, created_at DESC, run_id DESC);
CREATE INDEX IF NOT EXISTS work_agent_runs_board_idx ON public.work_agent_runs (user_id, board_item_id, run_id);

CREATE TABLE IF NOT EXISTS public.work_agent_outputs (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  run_id text NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  kind text NOT NULL CONSTRAINT work_agent_outputs_kind_check CHECK (kind IN ('proposal')),
  expires_at timestamptz NOT NULL,
  provider text NOT NULL CHECK (btrim(provider) <> ''),
  body text,
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'array'),
  state text NOT NULL CONSTRAINT work_agent_outputs_state_check
    CHECK (state IN ('pending','accepted','dismissed','stale','revoked','expired')),
  decision_id text CHECK (btrim(decision_id) <> '' AND length(decision_id) <= 160),
  applied_at timestamptz,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, run_id),
  UNIQUE (user_id, decision_id),
  FOREIGN KEY (user_id, run_id) REFERENCES public.work_agent_runs(user_id, run_id) ON DELETE CASCADE,
  CHECK (expires_at <= created_at + interval '24 hours')
);
CREATE INDEX IF NOT EXISTS work_agent_outputs_expiry_idx ON public.work_agent_outputs (user_id, expires_at, run_id);

CREATE TABLE IF NOT EXISTS public.work_request_receipts (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  operation text NOT NULL CHECK (btrim(operation) <> '' AND length(operation) <= 160),
  request_id text NOT NULL CHECK (btrim(request_id) <> '' AND length(request_id) <= 160),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  target_id text NOT NULL CHECK (btrim(target_id) <> '' AND length(target_id) <= 240),
  revision bigint NOT NULL CHECK (revision > 0),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  task_id text GENERATED ALWAYS AS (receipt->>'taskId') STORED NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, operation, request_id),
  FOREIGN KEY (user_id, task_id) REFERENCES public.unified_items(user_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS work_request_receipts_task_idx ON public.work_request_receipts (user_id, task_id);
CREATE INDEX IF NOT EXISTS work_request_receipts_age_idx ON public.work_request_receipts (user_id, created_at, operation, request_id);

ALTER TABLE public.work_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_agent_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_agent_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_agent_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_input_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_agent_outputs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_request_receipts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.work_agents, public.work_agent_bindings, public.work_agent_sources, public.work_agent_limits,
  public.work_input_grants, public.work_agent_runs, public.work_agent_outputs, public.work_request_receipts
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.work_agents, public.work_agent_bindings, public.work_agent_sources, public.work_agent_limits,
  public.work_input_grants, public.work_agent_runs, public.work_agent_outputs, public.work_request_receipts TO service_role;

CREATE OR REPLACE FUNCTION public.work_release_run()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $release$
BEGIN
  UPDATE public.work_agent_limits
  SET queued_count = CASE WHEN OLD.status = 'queued' THEN greatest(0, queued_count - 1) ELSE queued_count END,
      active_run_id = CASE WHEN active_run_id = OLD.run_id THEN NULL ELSE active_run_id END,
      revision = revision + 1, updated_at = clock_timestamp()
  WHERE user_id = OLD.user_id;
  RETURN OLD;
END;
$release$;
REVOKE ALL ON FUNCTION public.work_release_run() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER work_agent_runs_release
  AFTER DELETE ON public.work_agent_runs FOR EACH ROW
  WHEN (OLD.status IN ('queued','claimed','running')) EXECUTE FUNCTION public.work_release_run();

CREATE OR REPLACE FUNCTION public.work_commit(
  p_user uuid, p_revision bigint, p_items jsonb, p_changes jsonb, p_board jsonb,
  p_deadline timestamptz DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET timezone = 'UTC'
AS $work$
DECLARE
  v_revision bigint;
  v_error text := 'REVISION_CHANGED';
  v_row jsonb;
  v_change jsonb;
  v_op text;
  v_checked integer := 0;
  v_item record;
  v_relation record;
  v_sources text[] := ARRAY[]::text[];
  v_board_row jsonb;
  v_old jsonb;
  v_new jsonb;
  v_card jsonb;
  v_after jsonb;
  v_event jsonb;
  v_index integer;
  v_new_board jsonb;
  v_queued integer;
  v_active integer;
  v_active_id text;
BEGIN
  IF p_user IS NULL OR p_revision IS NULL OR p_revision < 0
      OR jsonb_typeof(p_items) IS DISTINCT FROM 'array'
      OR jsonb_typeof(p_changes) IS DISTINCT FROM 'array' THEN
    RAISE SQLSTATE 'P1001';
  END IF;
  INSERT INTO public.work_agent_limits (user_id) VALUES (p_user) ON CONFLICT (user_id) DO NOTHING;
  SELECT revision INTO v_revision FROM public.work_agent_limits WHERE user_id = p_user FOR UPDATE;
  IF v_revision IS DISTINCT FROM p_revision THEN
    RAISE SQLSTATE 'P1001';
  END IF;
  IF p_deadline IS NOT NULL AND p_deadline <= clock_timestamp() THEN
    v_error := 'EXPIRED';
    RAISE SQLSTATE 'P1001';
  END IF;

  v_error := 'SOURCE_CHANGED';
  IF (SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(p_items)) <> jsonb_array_length(p_items) THEN
    RAISE SQLSTATE 'P1001';
  END IF;
  FOR v_item IN
    SELECT i.id, i.item_type, i.attributes, to_jsonb(i) AS current_row, expected.value AS supplied
    FROM public.unified_items AS i
    JOIN jsonb_array_elements(p_items) AS expected ON i.id = expected.value->>'id'
    WHERE i.user_id = p_user
    ORDER BY i.id FOR UPDATE OF i
  LOOP
    IF v_item.current_row IS DISTINCT FROM v_item.supplied THEN
      IF v_item.id = p_board->>'id' THEN v_error := 'DOCUMENT_CHANGED'; END IF;
      RAISE SQLSTATE 'P1001';
    END IF;
    v_checked := v_checked + 1;
    IF v_item.id = p_board->>'id' THEN v_board_row := v_item.current_row; END IF;
    IF v_item.item_type IN ('document','note','reference') AND NOT (v_item.attributes ? 'workCanvas')
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(p_items) WHERE value #>> '{attributes,workCanvas,taskId}' = v_item.id
        ) THEN
      v_sources := array_append(v_sources, v_item.id);
    END IF;
  END LOOP;
  IF v_checked <> jsonb_array_length(p_items) THEN RAISE SQLSTATE 'P1001'; END IF;

  FOR v_relation IN
    SELECT relation_type, deleted_at FROM public.item_relations
    WHERE user_id = p_user AND from_item_id = ANY(v_sources)
    ORDER BY from_item_id, id FOR UPDATE
  LOOP
    IF v_relation.relation_type = 'derived_from' AND v_relation.deleted_at IS NULL THEN
      RAISE SQLSTATE 'P1001';
    END IF;
  END LOOP;

  IF p_board IS NOT NULL THEN
    v_error := 'DOCUMENT_CHANGED';
    v_old := v_board_row #> '{attributes,workCanvas}';
    v_new := p_board #> '{attributes,workCanvas}';
    IF jsonb_typeof(p_board) IS DISTINCT FROM 'object'
        OR p_board - ARRAY['id','version','attributes','cardId','documentId'] <> '{}'::jsonb
        OR v_board_row IS NULL OR v_board_row->'version' IS DISTINCT FROM p_board->'version'
        OR v_board_row->>'source' IS DISTINCT FROM 'manual' OR v_board_row->>'item_type' IS DISTINCT FROM 'note'
        OR v_board_row->>'ai_policy' IS DISTINCT FROM 'disabled' OR v_board_row->>'privacy_scope' IS DISTINCT FROM 'cloud_private'
        OR v_board_row->>'deleted_at' IS NOT NULL OR v_old->'schema' IS DISTINCT FROM '1'::jsonb
        OR v_old->>'taskId' IS DISTINCT FROM v_board_row->>'source_ref'
        OR jsonb_typeof(v_old->'createdAt') IS DISTINCT FROM 'string'
        OR jsonb_typeof(v_old->'cards') IS DISTINCT FROM 'array'
        OR jsonb_typeof(v_old->'events') IS DISTINCT FROM 'array'
        OR jsonb_typeof(v_new->'updatedAt') IS DISTINCT FROM 'string'
        OR jsonb_typeof(v_new->'events') IS DISTINCT FROM 'array'
        OR jsonb_typeof(v_new->'cards') IS DISTINCT FROM 'array'
        OR ((p_board->'attributes') - 'workCanvas') IS DISTINCT FROM ((v_board_row->'attributes') - 'workCanvas')
        OR NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(p_items)
          WHERE value->>'id' = v_old->>'taskId' AND value->>'deleted_at' IS NULL
            AND NOT (value->'attributes' ? 'workCanvas')
        ) THEN
      RAISE SQLSTATE 'P1001';
    END IF;
    SELECT (ordinality - 1)::int, value INTO STRICT v_index, v_card
    FROM jsonb_array_elements(v_old->'cards') WITH ORDINALITY
    WHERE value->'id' = p_board->'cardId';
    v_after := v_new->'cards'->v_index;
    v_event := v_new->'events'->-1;
    IF v_card->>'kind' IS DISTINCT FROM 'document'
        OR coalesce(v_card->'archived', 'false'::jsonb) <> 'false'::jsonb
        OR v_card #> '{document,id}' IS DISTINCT FROM p_board->'documentId'
        OR jsonb_typeof(p_board->'documentId') IS DISTINCT FROM 'string'
        OR jsonb_typeof(v_after #> '{document,content}') IS DISTINCT FROM 'string'
        OR v_after #> '{document,updatedAt}' IS DISTINCT FROM v_new->'updatedAt'
        OR ((v_new->'cards') - v_index) IS DISTINCT FROM ((v_old->'cards') - v_index)
        OR (v_after #- '{document,content}' #- '{document,updatedAt}')
           IS DISTINCT FROM (v_card #- '{document,content}' #- '{document,updatedAt}')
        OR v_event->'cardId' IS DISTINCT FROM p_board->'cardId'
        OR v_event->'at' IS DISTINCT FROM v_new->'updatedAt'
        OR jsonb_typeof(v_event->'id') IS DISTINCT FROM 'string'
        OR jsonb_typeof(v_event->'label') IS DISTINCT FROM 'string'
        OR v_new->'events' IS DISTINCT FROM (v_old->'events' || jsonb_build_array(v_event))
        OR (v_old - ARRAY['cards','events','updatedAt']) IS DISTINCT FROM (v_new - ARRAY['cards','events','updatedAt'])
        OR (SELECT count(*) FROM (
          SELECT 1 FROM public.unified_items AS i
          CROSS JOIN LATERAL jsonb_path_query(i.attributes, '$.workCanvas.cards[*].document.id') AS ref(value)
          WHERE i.user_id = p_user AND i.deleted_at IS NULL AND i.attributes ? 'workCanvas'
            AND ref.value = p_board->'documentId' LIMIT 2
        ) AS refs) <> 1 THEN
      RAISE SQLSTATE 'P1001';
    END IF;
    UPDATE public.unified_items AS i SET attributes = p_board->'attributes', version = version + 1, updated_at = clock_timestamp()
    WHERE user_id = p_user AND id = p_board->>'id' AND version = (p_board->>'version')::bigint AND deleted_at IS NULL
    RETURNING to_jsonb(i) INTO STRICT v_new_board;
  END IF;

  v_error := 'REVISION_CHANGED';
  FOR v_change IN SELECT value FROM jsonb_array_elements(p_changes)
  LOOP
    v_op := v_change->>'op';
    v_row := v_change->'row';
    IF jsonb_typeof(v_change) IS DISTINCT FROM 'object' OR v_change - ARRAY['table','op','row'] <> '{}'::jsonb
        OR v_op IS NULL OR v_op NOT IN ('put','delete') OR jsonb_typeof(v_row) IS DISTINCT FROM 'object'
        OR (v_row ? 'user_id' AND v_row->>'user_id' IS DISTINCT FROM p_user::text) THEN
      RAISE SQLSTATE 'P1001';
    END IF;
    v_row := v_row - 'user_id';
    IF v_op = 'put' THEN v_row := v_row - ARRAY['created_at','updated_at']; END IF;
    CASE v_change->>'table'
      WHEN 'work_agents' THEN
        IF NOT (v_row ?& ARRAY['agent_id']) THEN RAISE SQLSTATE 'P1001'; END IF;
        IF v_op = 'delete' THEN
          IF v_row - ARRAY['agent_id'] <> '{}'::jsonb THEN RAISE SQLSTATE 'P1001'; END IF;
          DELETE FROM public.work_agents
            WHERE user_id = p_user AND agent_id = v_row->>'agent_id';
        ELSE
          IF v_row - ARRAY['agent_id', 'name', 'role', 'executor', 'status', 'revision', 'persona_id'] <> '{}'::jsonb THEN
            RAISE SQLSTATE 'P1001';
          END IF;
          INSERT INTO public.work_agents (user_id, agent_id, name, role, executor, status, revision, persona_id)
            SELECT p_user, r.agent_id, r.name, r.role, r.executor, r.status, r.revision, r.persona_id
            FROM jsonb_populate_record(NULL::public.work_agents, v_row) AS r
          ON CONFLICT (user_id, agent_id) DO UPDATE SET
            name = EXCLUDED.name, role = EXCLUDED.role, executor = EXCLUDED.executor, status = EXCLUDED.status, revision =
              EXCLUDED.revision, persona_id = EXCLUDED.persona_id, updated_at = clock_timestamp();
        END IF;
      WHEN 'work_agent_bindings' THEN
        IF NOT (v_row ?& ARRAY['task_id', 'agent_id']) THEN RAISE SQLSTATE 'P1001'; END IF;
        IF v_op = 'delete' THEN
          IF v_row - ARRAY['task_id', 'agent_id'] <> '{}'::jsonb THEN RAISE SQLSTATE 'P1001'; END IF;
          DELETE FROM public.work_agent_bindings
            WHERE user_id = p_user AND task_id = v_row->>'task_id' AND agent_id = v_row->>'agent_id';
        ELSE
          IF v_row - ARRAY['task_id', 'agent_id', 'board_item_id', 'status', 'permissions', 'revision'] <> '{}'::jsonb
            THEN
            RAISE SQLSTATE 'P1001';
          END IF;
          INSERT INTO public.work_agent_bindings (user_id, task_id, agent_id, board_item_id, status, permissions,
            revision)
            SELECT p_user, r.task_id, r.agent_id, r.board_item_id, r.status, r.permissions, r.revision
            FROM jsonb_populate_record(NULL::public.work_agent_bindings, v_row) AS r
          ON CONFLICT (user_id, task_id, agent_id) DO UPDATE SET
            board_item_id = EXCLUDED.board_item_id, status = EXCLUDED.status, permissions = EXCLUDED.permissions, revision
              = EXCLUDED.revision, updated_at = clock_timestamp();
        END IF;
      WHEN 'work_agent_sources' THEN
        IF NOT (v_row ?& ARRAY['task_id', 'agent_id', 'source_id']) THEN RAISE SQLSTATE 'P1001'; END IF;
        IF v_op = 'delete' THEN
          IF v_row - ARRAY['task_id', 'agent_id', 'source_id'] <> '{}'::jsonb THEN RAISE SQLSTATE 'P1001'; END IF;
          DELETE FROM public.work_agent_sources
            WHERE user_id = p_user AND task_id = v_row->>'task_id' AND agent_id = v_row->>'agent_id' AND source_id =
              v_row->>'source_id';
        ELSE
          IF v_row - ARRAY['task_id', 'agent_id', 'source_id', 'purpose', 'policy_version', 'binding_revision'] <>
            '{}'::jsonb THEN
            RAISE SQLSTATE 'P1001';
          END IF;
          INSERT INTO public.work_agent_sources (user_id, task_id, agent_id, source_id, purpose, policy_version,
            binding_revision)
            SELECT p_user, r.task_id, r.agent_id, r.source_id, r.purpose, r.policy_version, r.binding_revision
            FROM jsonb_populate_record(NULL::public.work_agent_sources, v_row) AS r
          ON CONFLICT (user_id, task_id, agent_id, source_id) DO UPDATE SET
            purpose = EXCLUDED.purpose, policy_version = EXCLUDED.policy_version, binding_revision =
              EXCLUDED.binding_revision, updated_at = clock_timestamp();
        END IF;
      WHEN 'work_input_grants' THEN
        IF NOT (v_row ?& ARRAY['grant_id']) THEN RAISE SQLSTATE 'P1001'; END IF;
        IF v_op = 'delete' THEN
          IF v_row - ARRAY['grant_id'] <> '{}'::jsonb THEN RAISE SQLSTATE 'P1001'; END IF;
          DELETE FROM public.work_input_grants
            WHERE user_id = p_user AND grant_id = v_row->>'grant_id';
        ELSE
          IF v_row - ARRAY['grant_id', 'request_id', 'operation', 'fingerprint', 'scope', 'expires_at', 'consumed_at'] <>
            '{}'::jsonb THEN
            RAISE SQLSTATE 'P1001';
          END IF;
          INSERT INTO public.work_input_grants (user_id, grant_id, request_id, operation, fingerprint, scope, expires_at,
            consumed_at)
            SELECT p_user, r.grant_id, r.request_id, r.operation, r.fingerprint, r.scope, r.expires_at, r.consumed_at
            FROM jsonb_populate_record(NULL::public.work_input_grants, v_row) AS r
          ON CONFLICT (user_id, grant_id) DO UPDATE SET
            request_id = EXCLUDED.request_id, operation = EXCLUDED.operation, fingerprint = EXCLUDED.fingerprint, scope =
              EXCLUDED.scope, expires_at = EXCLUDED.expires_at, consumed_at = EXCLUDED.consumed_at, updated_at =
              clock_timestamp();
        END IF;
      WHEN 'work_agent_runs' THEN
        IF NOT (v_row ?& ARRAY['run_id']) THEN RAISE SQLSTATE 'P1001'; END IF;
        IF v_op = 'delete' THEN
          IF v_row - ARRAY['run_id'] <> '{}'::jsonb THEN RAISE SQLSTATE 'P1001'; END IF;
          DELETE FROM public.work_agent_runs
            WHERE user_id = p_user AND run_id = v_row->>'run_id';
        ELSE
          IF v_row - ARRAY['run_id', 'task_id', 'board_item_id', 'agent_id', 'thread_id', 'operation', 'request_id',
            'fingerprint', 'scope', 'grant_id', 'prompt', 'status', 'revision', 'attempt', 'available_at', 'lease_id',
            'lease_until', 'started_at', 'cancel_requested_at', 'finished_at', 'reason', 'delivery'] <> '{}'::jsonb THEN
            RAISE SQLSTATE 'P1001';
          END IF;
          INSERT INTO public.work_agent_runs (user_id, run_id, task_id, board_item_id, agent_id, thread_id, operation,
            request_id, fingerprint, scope, grant_id, prompt, status, revision, attempt, available_at, lease_id,
            lease_until, started_at, cancel_requested_at, finished_at, reason, delivery)
            SELECT p_user, r.run_id, r.task_id, r.board_item_id, r.agent_id, r.thread_id, r.operation, r.request_id,
              r.fingerprint, r.scope, r.grant_id, r.prompt, r.status, r.revision, r.attempt, r.available_at, r.lease_id,
              r.lease_until, r.started_at, r.cancel_requested_at, r.finished_at, r.reason, r.delivery
            FROM jsonb_populate_record(NULL::public.work_agent_runs, v_row) AS r
          ON CONFLICT (user_id, run_id) DO UPDATE SET
            task_id = EXCLUDED.task_id, board_item_id = EXCLUDED.board_item_id, agent_id = EXCLUDED.agent_id, thread_id =
              EXCLUDED.thread_id, operation = EXCLUDED.operation, request_id = EXCLUDED.request_id, fingerprint =
              EXCLUDED.fingerprint, scope = EXCLUDED.scope, grant_id = EXCLUDED.grant_id, prompt = EXCLUDED.prompt, status
              = EXCLUDED.status, revision = EXCLUDED.revision, attempt = EXCLUDED.attempt, available_at =
              EXCLUDED.available_at, lease_id = EXCLUDED.lease_id, lease_until = EXCLUDED.lease_until, started_at =
              EXCLUDED.started_at, cancel_requested_at = EXCLUDED.cancel_requested_at, finished_at = EXCLUDED.finished_at,
              reason = EXCLUDED.reason, delivery = EXCLUDED.delivery, updated_at = clock_timestamp();
        END IF;
      WHEN 'work_agent_outputs' THEN
        IF NOT (v_row ?& ARRAY['run_id']) THEN RAISE SQLSTATE 'P1001'; END IF;
        IF v_op = 'delete' THEN
          IF v_row - ARRAY['run_id'] <> '{}'::jsonb THEN RAISE SQLSTATE 'P1001'; END IF;
          DELETE FROM public.work_agent_outputs
            WHERE user_id = p_user AND run_id = v_row->>'run_id';
        ELSE
          IF v_row - ARRAY['run_id', 'revision', 'kind', 'expires_at', 'provider', 'body', 'evidence', 'state',
            'decision_id', 'applied_at', 'read_at'] <> '{}'::jsonb THEN
            RAISE SQLSTATE 'P1001';
          END IF;
          INSERT INTO public.work_agent_outputs (user_id, run_id, revision, kind, expires_at, provider, body, evidence,
            state, decision_id, applied_at, read_at)
            SELECT p_user, r.run_id, r.revision, r.kind, r.expires_at, r.provider, r.body, r.evidence, r.state,
              r.decision_id, r.applied_at, r.read_at
            FROM jsonb_populate_record(NULL::public.work_agent_outputs, v_row) AS r
          ON CONFLICT (user_id, run_id) DO UPDATE SET
            revision = EXCLUDED.revision, kind = EXCLUDED.kind, expires_at = EXCLUDED.expires_at, provider =
              EXCLUDED.provider, body = EXCLUDED.body, evidence = EXCLUDED.evidence, state = EXCLUDED.state, decision_id =
              EXCLUDED.decision_id, applied_at = EXCLUDED.applied_at, read_at = EXCLUDED.read_at, updated_at =
              clock_timestamp();
        END IF;
      WHEN 'work_request_receipts' THEN
        IF NOT (v_row ?& ARRAY['operation', 'request_id']) THEN RAISE SQLSTATE 'P1001'; END IF;
        IF v_op = 'delete' THEN
          IF v_row - ARRAY['operation', 'request_id'] <> '{}'::jsonb THEN RAISE SQLSTATE 'P1001'; END IF;
          DELETE FROM public.work_request_receipts
            WHERE user_id = p_user AND operation = v_row->>'operation' AND request_id = v_row->>'request_id';
        ELSE
          IF v_row - ARRAY['operation', 'request_id', 'target_id', 'fingerprint', 'revision', 'receipt'] <> '{}'::jsonb
            THEN
            RAISE SQLSTATE 'P1001';
          END IF;
          INSERT INTO public.work_request_receipts (user_id, operation, request_id, target_id, fingerprint, revision,
            receipt)
            SELECT p_user, r.operation, r.request_id, r.target_id, r.fingerprint, r.revision, r.receipt
            FROM jsonb_populate_record(NULL::public.work_request_receipts, v_row) AS r;
        END IF;
      ELSE RAISE SQLSTATE 'P1001';
    END CASE;
  END LOOP;

  SELECT count(*) FILTER (WHERE status = 'queued'), count(*) FILTER (WHERE status IN ('claimed','running')),
         min(run_id) FILTER (WHERE status IN ('claimed','running'))
  INTO v_queued, v_active, v_active_id
  FROM public.work_agent_runs
  WHERE user_id = p_user AND status IN ('queued','claimed','running');
  IF v_queued > 5 OR v_active > 1 THEN RAISE SQLSTATE 'P1001'; END IF;
  UPDATE public.work_agent_limits
  SET revision = v_revision + 1, queued_count = v_queued, active_run_id = v_active_id, updated_at = clock_timestamp()
  WHERE user_id = p_user;
  IF p_deadline IS NOT NULL AND p_deadline <= clock_timestamp() THEN
    v_error := 'EXPIRED';
    RAISE SQLSTATE 'P1001';
  END IF;
  RETURN jsonb_build_object('ok', true, 'revision', v_revision + 1)
      || CASE WHEN v_new_board IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('board', v_new_board) END;
EXCEPTION
  WHEN SQLSTATE 'P1001' OR data_exception OR integrity_constraint_violation OR no_data_found OR too_many_rows THEN
    RETURN jsonb_build_object('ok', false, 'code', v_error);
END;
$work$;

REVOKE ALL ON FUNCTION public.work_commit(uuid, bigint, jsonb, jsonb, jsonb, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.work_commit(uuid, bigint, jsonb, jsonb, jsonb, timestamptz) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
