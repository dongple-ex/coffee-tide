BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.work_agents
  DROP CONSTRAINT work_agents_role_check,
  DROP CONSTRAINT work_agents_status_check,
  ADD CONSTRAINT work_agents_role_check CHECK (role IN ('writer','reviewer')),
  ADD CONSTRAINT work_agents_status_check CHECK (status IN ('draft','active','paused'));
ALTER TABLE public.work_agent_bindings
  DROP CONSTRAINT work_agent_bindings_status_check,
  ADD CONSTRAINT work_agent_bindings_status_check CHECK (status IN ('active','paused','revoked'));
ALTER TABLE public.work_input_grants
  DROP CONSTRAINT work_input_grants_operation_check,
  ADD CONSTRAINT work_input_grants_operation_check CHECK (operation IN ('revise_document','create_document','review'));
ALTER TABLE public.work_agent_runs
  DROP CONSTRAINT work_agent_runs_operation_check,
  ADD CONSTRAINT work_agent_runs_operation_check CHECK (operation IN ('revise_document','create_document','review')),
  ADD COLUMN IF NOT EXISTS parent_run_id text GENERATED ALWAYS AS (scope->>'parentRunId') STORED,
  ADD COLUMN IF NOT EXISTS parent_output_revision bigint GENERATED ALWAYS AS ((scope->>'parentOutputRevision')::bigint) STORED,
  ADD COLUMN IF NOT EXISTS memory_refs jsonb GENERATED ALWAYS AS (scope->'memoryRefs') STORED;
ALTER TABLE public.work_agent_outputs
  DROP CONSTRAINT work_agent_outputs_kind_check,
  DROP CONSTRAINT work_agent_outputs_state_check,
  ADD CONSTRAINT work_agent_outputs_kind_check CHECK (kind IN ('proposal','document','review')),
  ADD CONSTRAINT work_agent_outputs_state_check CHECK (
    (state IN ('pending','stale','revoked','expired')
      OR (kind = 'proposal' AND state IN ('accepted','dismissed'))
      OR (kind = 'document' AND state IN ('attached','needs_review')))
    AND (kind <> 'review' OR (decision_id IS NULL AND applied_at IS NULL))
  );
ALTER TABLE public.work_request_receipts ALTER COLUMN task_id DROP NOT NULL;

DO $constraints$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.work_agent_runs'::regclass
                 AND conname = 'work_agent_runs_parent_key') THEN
    ALTER TABLE public.work_agent_runs
      ADD CONSTRAINT work_agent_runs_parent_key FOREIGN KEY (user_id,parent_run_id)
        REFERENCES public.work_agent_outputs(user_id,run_id) ON DELETE CASCADE,
      ADD CONSTRAINT work_agent_runs_parent_check CHECK (
        (operation = 'review' AND parent_run_id IS NOT NULL AND parent_run_id <> run_id
          AND parent_output_revision IS NOT NULL AND parent_output_revision > 0)
        OR (operation <> 'review' AND parent_run_id IS NULL AND parent_output_revision IS NULL)
      ),
      ADD CONSTRAINT work_agent_runs_memory_refs_check CHECK (
        memory_refs IS NULL OR (jsonb_typeof(memory_refs) = 'array' AND jsonb_array_length(memory_refs) <= 11)
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.work_request_receipts'::regclass
                 AND conname = 'work_request_receipts_task_required') THEN
    ALTER TABLE public.work_request_receipts ADD CONSTRAINT work_request_receipts_task_required
      CHECK (operation = 'agent' OR task_id IS NOT NULL);
  END IF;
END;
$constraints$;
CREATE INDEX IF NOT EXISTS work_agent_runs_parent_idx
  ON public.work_agent_runs (user_id, parent_run_id, parent_output_revision) WHERE parent_run_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.work_agent_memories (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  memory_id text NOT NULL CHECK (btrim(memory_id) <> '' AND length(memory_id) <= 240),
  task_id text NOT NULL,
  agent_id text NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  kind text NOT NULL CHECK (kind IN ('decision','summary')),
  state text NOT NULL CHECK (state IN ('candidate','confirmed','stale','discarded','expired','revoked')),
  content text CHECK (btrim(content) <> '' AND length(content) <= 2000),
  decision_key text CHECK (btrim(decision_key) <> '' AND length(decision_key) <= 240),
  thread_id text CHECK (btrim(thread_id) <> '' AND length(thread_id) <= 240),
  allow_model_use boolean NOT NULL DEFAULT false,
  confirmed_by uuid CHECK (confirmed_by = user_id),
  confirmed_at timestamptz,
  expires_at timestamptz,
  reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id,memory_id),
  FOREIGN KEY (user_id,task_id,agent_id) REFERENCES public.work_agent_bindings(user_id,task_id,agent_id) ON DELETE CASCADE,
  UNIQUE (user_id,memory_id,task_id),
  CHECK ((kind = 'decision' AND thread_id IS NULL) OR
         (kind = 'summary' AND thread_id IS NOT NULL AND decision_key IS NULL AND state <> 'candidate')),
  CHECK (state <> 'confirmed' OR (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL
         AND (kind <> 'decision' OR decision_key IS NOT NULL))),
  CHECK (state <> 'candidate' OR (confirmed_by IS NULL AND confirmed_at IS NULL)),
  CHECK ((state IN ('candidate','confirmed','stale')) = (content IS NOT NULL)),
  CHECK (state = 'confirmed' OR NOT allow_model_use),
  CHECK ((kind <> 'summary' AND state <> 'candidate') OR state NOT IN ('candidate','confirmed')
         OR (expires_at IS NOT NULL AND expires_at <= updated_at + interval '7 days'))
);
CREATE UNIQUE INDEX IF NOT EXISTS work_agent_memories_decision_idx
  ON public.work_agent_memories (user_id,task_id,decision_key) WHERE kind = 'decision' AND state = 'confirmed';
CREATE INDEX IF NOT EXISTS work_agent_memories_list_idx
  ON public.work_agent_memories (user_id,task_id,agent_id,state,updated_at DESC,memory_id DESC);
CREATE INDEX IF NOT EXISTS work_agent_memories_expiry_idx
  ON public.work_agent_memories (user_id,expires_at,memory_id) WHERE expires_at IS NOT NULL AND content IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.work_memory_sources (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  memory_id text NOT NULL,
  source_kind text NOT NULL CHECK (source_kind IN ('item','output','user')),
  source_id text NOT NULL CHECK (btrim(source_id) <> '' AND length(source_id) <= 240),
  source_revision bigint NOT NULL CHECK (source_revision > 0),
  memory_revision bigint NOT NULL CHECK (memory_revision > 0),
  valid_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id,memory_id,source_kind,source_id),
  FOREIGN KEY (user_id,memory_id) REFERENCES public.work_agent_memories(user_id,memory_id) ON DELETE CASCADE,
  CHECK (source_kind <> 'user' OR source_id = memory_id)
);
CREATE INDEX IF NOT EXISTS work_memory_sources_impact_idx
  ON public.work_memory_sources (user_id,source_kind,source_id,source_revision,memory_id);

CREATE TABLE IF NOT EXISTS public.work_memory_shares (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  memory_id text NOT NULL,
  task_id text NOT NULL,
  recipient_agent_id text NOT NULL,
  memory_revision bigint NOT NULL CHECK (memory_revision > 0),
  binding_revision bigint NOT NULL CHECK (binding_revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id,memory_id,recipient_agent_id),
  FOREIGN KEY (user_id,memory_id,task_id) REFERENCES public.work_agent_memories(user_id,memory_id,task_id) ON DELETE CASCADE,
  FOREIGN KEY (user_id,task_id,recipient_agent_id) REFERENCES public.work_agent_bindings(user_id,task_id,agent_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS work_memory_shares_recipient_idx
  ON public.work_memory_shares (user_id,task_id,recipient_agent_id,memory_id);

ALTER TABLE public.work_agent_memories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_memory_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_memory_shares ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.work_agent_memories, public.work_memory_sources, public.work_memory_shares
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.work_agent_memories, public.work_memory_sources, public.work_memory_shares TO service_role;

CREATE OR REPLACE FUNCTION work_private.review_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $review$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (OLD.operation, OLD.task_id, OLD.board_item_id, OLD.agent_id, OLD.parent_run_id, OLD.parent_output_revision)
       IS DISTINCT FROM (NEW.operation, NEW.task_id, NEW.board_item_id, NEW.agent_id, NEW.parent_run_id, NEW.parent_output_revision) THEN
      RAISE check_violation;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.operation = 'review' AND NOT EXISTS (
    SELECT 1 FROM public.work_agent_runs parent
    JOIN public.work_agent_outputs o USING (user_id,run_id)
    JOIN public.work_agent_bindings bw USING (user_id,task_id,agent_id,board_item_id)
    JOIN public.work_agents w ON w.user_id = parent.user_id AND w.agent_id = parent.agent_id
    JOIN public.work_agent_bindings br ON br.user_id = parent.user_id AND br.task_id = parent.task_id
      AND br.board_item_id = parent.board_item_id AND br.agent_id = NEW.agent_id
    JOIN public.work_agents r ON r.user_id = br.user_id AND r.agent_id = br.agent_id
    WHERE parent.user_id = NEW.user_id AND parent.run_id = NEW.parent_run_id
      AND parent.task_id = NEW.task_id AND parent.board_item_id = NEW.board_item_id
      AND parent.agent_id <> NEW.agent_id AND parent.thread_id <> NEW.thread_id
      AND parent.operation = 'create_document' AND parent.status = 'succeeded'
      AND o.revision = NEW.parent_output_revision AND o.kind = 'document' AND o.body IS NOT NULL
      AND o.expires_at > clock_timestamp() AND o.state IN ('pending','needs_review','attached')
      AND w.role = 'writer' AND r.role = 'reviewer' AND w.status = 'active' AND r.status = 'active'
      AND bw.status = 'active' AND br.status = 'active' AND br.permissions ? 'review'
      AND NEW.scope->>'operation' = 'review' AND NEW.scope->>'taskId' = NEW.task_id
      AND NEW.scope->>'boardItemId' = NEW.board_item_id AND NEW.scope->>'agentId' = NEW.agent_id
      AND NEW.scope #> '{expectedVersions,binding}' = to_jsonb(br.revision)
      AND NEW.scope->'agentRevision' = to_jsonb(r.revision)
  ) THEN
    RAISE check_violation;
  END IF;
  RETURN NEW;
END;
$review$;
REVOKE ALL ON FUNCTION work_private.review_guard() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER work_review_parent
  AFTER INSERT OR UPDATE ON public.work_agent_runs FOR EACH ROW EXECUTE FUNCTION work_private.review_guard();

CREATE OR REPLACE FUNCTION work_private.check_binding()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $binding$
DECLARE
  v_role text;
BEGIN
  SELECT role INTO STRICT v_role FROM public.work_agents WHERE user_id=NEW.user_id AND agent_id=NEW.agent_id;
  IF NOT (NEW.permissions <@ '["create_document","revise_document","review","observe","use_memory"]'::jsonb)
      OR (v_role = 'reviewer' AND NEW.permissions ?| ARRAY['create_document','revise_document'])
      OR (v_role = 'writer' AND NEW.permissions ? 'review') THEN
    RAISE check_violation;
  END IF;
  RETURN NEW;
END;
$binding$;
REVOKE ALL ON FUNCTION work_private.check_binding() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER work_check_binding
  AFTER INSERT OR UPDATE OF permissions,agent_id ON public.work_agent_bindings
  FOR EACH ROW EXECUTE FUNCTION work_private.check_binding();

CREATE OR REPLACE FUNCTION work_private.write_memory(p_user uuid, p_change jsonb, p_enabled boolean)
RETURNS text LANGUAGE plpgsql SET search_path = ''
AS $memory$
DECLARE
  t text := p_change->>'table';
  op text := p_change->>'op';
  data jsonb := p_change->'row';
  current_memory public.work_agent_memories%ROWTYPE;
  m public.work_agent_memories%ROWTYPE;
  s public.work_memory_sources%ROWTYPE;
  h public.work_memory_shares%ROWTYPE;
BEGIN
  IF p_change - ARRAY['op','row','table'] <> '{}'::jsonb OR op IS NULL OR op NOT IN ('put','delete')
      OR jsonb_typeof(data) IS DISTINCT FROM 'object' OR jsonb_typeof(data->'memory_id') IS DISTINCT FROM 'string'
      OR (data ? 'user_id' AND data->>'user_id' IS DISTINCT FROM p_user::text) THEN
    RAISE check_violation;
  END IF;
  data := data - 'user_id';
  IF op = 'put' THEN data := data - ARRAY['created_at','updated_at']; END IF;
  SELECT * INTO current_memory FROM public.work_agent_memories
  WHERE user_id = p_user AND memory_id = data->>'memory_id' FOR UPDATE;
  CASE t
    WHEN 'work_agent_memories' THEN
      IF op = 'delete' THEN
        IF data - 'memory_id' <> '{}'::jsonb THEN RAISE check_violation; END IF;
        DELETE FROM public.work_agent_memories WHERE user_id = p_user AND memory_id = data->>'memory_id';
      ELSE
        IF data - ARRAY['memory_id','task_id','agent_id','revision','kind','state','content','decision_key','thread_id',
                        'allow_model_use','confirmed_by','confirmed_at','expires_at','reason'] <> '{}'::jsonb THEN
          RAISE check_violation;
        END IF;
        SELECT * INTO m FROM jsonb_populate_record(NULL::public.work_agent_memories,data);
        IF current_memory.memory_id IS NULL THEN
          IF m.revision <> 1 OR m.state NOT IN ('candidate','confirmed') THEN RAISE check_violation; END IF;
        ELSIF (m.task_id,m.agent_id,m.kind,m.thread_id) IS DISTINCT FROM
              (current_memory.task_id,current_memory.agent_id,current_memory.kind,current_memory.thread_id)
            OR current_memory.state IN ('discarded','expired','revoked')
            OR (m.state = 'candidate' AND current_memory.state <> 'candidate') THEN
          RAISE check_violation;
        ELSIF m.kind = 'summary' AND m.revision = current_memory.revision THEN
          IF (to_jsonb(m) - ARRAY['user_id','created_at','updated_at','expires_at']) IS DISTINCT FROM
             (to_jsonb(current_memory) - ARRAY['user_id','created_at','updated_at','expires_at'])
             OR current_memory.state <> 'confirmed' OR current_memory.expires_at <= clock_timestamp()
             OR m.expires_at < current_memory.expires_at THEN RAISE check_violation; END IF;
        ELSIF m.revision <> current_memory.revision + 1 THEN
          RAISE check_violation;
        END IF;
        IF m.state IN ('candidate','confirmed') AND (NOT p_enabled OR NOT EXISTS (
          SELECT 1 FROM public.work_agent_bindings b JOIN public.work_agents a USING (user_id,agent_id)
          JOIN public.unified_items i ON i.user_id = b.user_id AND i.id = b.task_id
          WHERE b.user_id = p_user AND b.task_id = m.task_id AND b.agent_id = m.agent_id
            AND i.deleted_at IS NULL AND b.status = 'active' AND a.status = 'active'
        )) THEN RAISE check_violation; END IF;
        INSERT INTO public.work_agent_memories (user_id,memory_id,task_id,agent_id,revision,kind,state,content,decision_key,
          thread_id,allow_model_use,confirmed_by,confirmed_at,expires_at,reason)
        VALUES (p_user,m.memory_id,m.task_id,m.agent_id,m.revision,m.kind,m.state,m.content,m.decision_key,
          m.thread_id,m.allow_model_use,m.confirmed_by,m.confirmed_at,m.expires_at,m.reason)
        ON CONFLICT (user_id,memory_id) DO UPDATE SET revision=EXCLUDED.revision,state=EXCLUDED.state,content=EXCLUDED.content,
          decision_key=EXCLUDED.decision_key,allow_model_use=EXCLUDED.allow_model_use,confirmed_by=EXCLUDED.confirmed_by,
          confirmed_at=EXCLUDED.confirmed_at,expires_at=EXCLUDED.expires_at,reason=EXCLUDED.reason,updated_at=clock_timestamp();
      END IF;
    WHEN 'work_memory_sources' THEN
      IF NOT (data ?& ARRAY['source_kind','source_id']) THEN RAISE check_violation; END IF;
      IF op = 'delete' THEN
        IF data - ARRAY['memory_id','source_kind','source_id'] <> '{}'::jsonb THEN RAISE check_violation; END IF;
        DELETE FROM public.work_memory_sources WHERE user_id = p_user AND memory_id = data->>'memory_id'
          AND source_kind = data->>'source_kind' AND source_id = data->>'source_id';
      ELSE
        IF data - ARRAY['memory_id','source_kind','source_id','source_revision','memory_revision','valid_until'] <> '{}'::jsonb THEN
          RAISE check_violation;
        END IF;
        SELECT * INTO s FROM jsonb_populate_record(NULL::public.work_memory_sources,data);
        IF s.memory_revision IS DISTINCT FROM current_memory.revision
            OR current_memory.state NOT IN ('candidate','confirmed','stale') THEN RAISE check_violation; END IF;
        IF current_memory.state <> 'stale' AND (NOT p_enabled
          OR (s.source_kind = 'user' AND (s.source_revision <> s.memory_revision OR current_memory.confirmed_by IS DISTINCT FROM p_user))
          OR (s.source_kind = 'item' AND NOT EXISTS (
            SELECT 1 FROM public.unified_items i JOIN public.work_agent_sources a ON a.user_id=i.user_id AND a.source_id=i.id
            WHERE i.user_id=p_user AND i.id=s.source_id AND i.deleted_at IS NULL AND i.version=s.source_revision
              AND i.ai_policy='cloud_allowed' AND i.privacy_scope IN ('cloud_private','external_allowed')
              AND a.task_id=current_memory.task_id AND a.agent_id=current_memory.agent_id
          ))
          OR (s.source_kind = 'output' AND NOT EXISTS (
            SELECT 1 FROM public.work_agent_runs r JOIN public.work_agent_outputs o USING (user_id,run_id)
            WHERE r.user_id=p_user AND r.run_id=s.source_id AND r.status='succeeded' AND o.revision=s.source_revision
              AND r.task_id=current_memory.task_id AND r.agent_id=current_memory.agent_id
              AND (s.valid_until IS NULL OR s.valid_until <= o.expires_at)
              AND (current_memory.kind <> 'summary' OR (s.valid_until IS NOT NULL AND r.thread_id=current_memory.thread_id))
          ))) THEN RAISE check_violation; END IF;
        INSERT INTO public.work_memory_sources(user_id,memory_id,source_kind,source_id,source_revision,memory_revision,valid_until)
        VALUES (p_user,s.memory_id,s.source_kind,s.source_id,s.source_revision,s.memory_revision,s.valid_until)
        ON CONFLICT (user_id,memory_id,source_kind,source_id) DO UPDATE SET source_revision=EXCLUDED.source_revision,
          memory_revision=EXCLUDED.memory_revision,valid_until=EXCLUDED.valid_until,updated_at=clock_timestamp();
      END IF;
    WHEN 'work_memory_shares' THEN
      IF NOT (data ? 'recipient_agent_id') THEN RAISE check_violation; END IF;
      IF op = 'delete' THEN
        IF data - ARRAY['memory_id','recipient_agent_id'] <> '{}'::jsonb THEN RAISE check_violation; END IF;
        DELETE FROM public.work_memory_shares WHERE user_id=p_user AND memory_id=data->>'memory_id'
          AND recipient_agent_id=data->>'recipient_agent_id';
      ELSE
        IF NOT p_enabled OR data - ARRAY['memory_id','task_id','recipient_agent_id','memory_revision','binding_revision'] <> '{}'::jsonb THEN
          RAISE check_violation;
        END IF;
        SELECT * INTO h FROM jsonb_populate_record(NULL::public.work_memory_shares,data);
        IF current_memory.state IS DISTINCT FROM 'confirmed' OR current_memory.kind <> 'decision'
          OR current_memory.task_id IS DISTINCT FROM h.task_id OR current_memory.agent_id = h.recipient_agent_id
          OR current_memory.revision <> h.memory_revision
          OR NOT EXISTS (
            SELECT 1 FROM public.work_agent_bindings b JOIN public.work_agents a USING (user_id,agent_id)
            WHERE b.user_id=p_user AND b.task_id=h.task_id AND b.agent_id=h.recipient_agent_id
              AND b.status='active' AND a.status='active' AND b.revision=h.binding_revision
          ) THEN RAISE check_violation; END IF;
        INSERT INTO public.work_memory_shares(user_id,memory_id,task_id,recipient_agent_id,memory_revision,binding_revision)
        VALUES (p_user,h.memory_id,h.task_id,h.recipient_agent_id,h.memory_revision,h.binding_revision)
        ON CONFLICT (user_id,memory_id,recipient_agent_id) DO UPDATE SET memory_revision=EXCLUDED.memory_revision,
          binding_revision=EXCLUDED.binding_revision,updated_at=clock_timestamp();
      END IF;
    ELSE RAISE check_violation;
  END CASE;
  RETURN data->>'memory_id';
END;
$memory$;
REVOKE ALL ON FUNCTION work_private.write_memory(uuid,jsonb,boolean) FROM PUBLIC, anon, authenticated, service_role;

DO $move$
BEGIN
  IF to_regprocedure('work_private.work_commit_v2(uuid,bigint,jsonb,jsonb,jsonb,timestamptz)') IS NULL THEN
    ALTER FUNCTION public.work_commit(uuid,bigint,jsonb,jsonb,jsonb,timestamptz) SET SCHEMA work_private;
    ALTER FUNCTION work_private.work_commit(uuid,bigint,jsonb,jsonb,jsonb,timestamptz) RENAME TO work_commit_v2;
  END IF;
END;
$move$;
REVOKE ALL ON FUNCTION work_private.work_commit_v2(uuid,bigint,jsonb,jsonb,jsonb,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE INDEX IF NOT EXISTS work_agent_runs_retention_idx
  ON public.work_agent_runs (user_id,finished_at,run_id) WHERE finished_at IS NOT NULL;
CREATE OR REPLACE FUNCTION public.work_prunable_runs(p_user uuid,p_cutoff timestamptz,p_limit integer)
RETURNS TABLE(run_id text) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $prune$
  SELECT r.run_id FROM public.work_agent_runs r
  WHERE r.user_id=p_user AND r.finished_at < p_cutoff AND r.status NOT IN ('queued','claimed','running')
    AND NOT EXISTS (SELECT 1 FROM public.work_memory_sources s
      WHERE s.user_id=r.user_id AND s.source_kind='output' AND s.source_id=r.run_id)
    AND NOT EXISTS (SELECT 1 FROM public.work_agent_runs c
      WHERE c.user_id=r.user_id AND c.parent_run_id=r.run_id)
  ORDER BY r.finished_at,r.run_id LIMIT least(100,greatest(p_limit,0));
$prune$;
REVOKE ALL ON FUNCTION public.work_prunable_runs(uuid,timestamptz,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.work_prunable_runs(uuid,timestamptz,integer) TO service_role;

CREATE OR REPLACE FUNCTION work_private.work_commit_v3(
  p_user uuid, p_revision bigint, p_items jsonb, p_changes jsonb, p_board jsonb, p_deadline timestamptz, p_enabled boolean
) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' SET timezone = 'UTC'
AS $commit$
DECLARE
  v_base jsonb := '[]';
  v_memory jsonb := '[]';
  v_entry jsonb;
  v_result jsonb;
  v_ids text[] := ARRAY[]::text[];
  v_id text;
BEGIN
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'array' THEN RAISE check_violation; END IF;
  FOR v_entry IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
    IF v_entry->>'table' IN ('work_agent_memories','work_memory_sources','work_memory_shares') THEN
      IF p_board IS NOT NULL THEN RAISE check_violation; END IF;
      v_memory := v_memory || jsonb_build_array(v_entry);
    ELSE
      IF v_entry->>'op'='delete' AND v_entry->>'table' IN ('work_agent_runs','work_agent_outputs')
          AND v_entry - ARRAY['table','op','row']='{}'::jsonb
          AND (v_entry->'row') - 'user_id' = jsonb_build_object('run_id',v_entry #>> '{row,run_id}')
          AND (NOT (v_entry->'row' ? 'user_id') OR v_entry #>> '{row,user_id}'=p_user::text)
          AND (EXISTS (SELECT 1 FROM public.work_memory_sources s WHERE s.user_id=p_user
                AND s.source_kind='output' AND s.source_id=v_entry #>> '{row,run_id}')
            OR EXISTS (SELECT 1 FROM public.work_agent_runs c WHERE c.user_id=p_user
                AND c.parent_run_id=v_entry #>> '{row,run_id}')) THEN
        CONTINUE;
      END IF;
      IF NOT p_enabled AND v_entry->>'op' = 'put' AND (
        (v_entry->>'table' IN ('work_agent_runs','work_input_grants') AND (
          v_entry #>> '{row,operation}' = 'review' OR coalesce(v_entry #> '{row,scope,memoryRefs}','[]') <> '[]'::jsonb)
          AND coalesce(v_entry #>> '{row,status}','queued') IN ('queued','claimed','running'))
        OR (v_entry->>'table' = 'work_agents' AND v_entry #>> '{row,role}' = 'reviewer')
        OR (v_entry->>'table' = 'work_agent_bindings' AND (v_entry #> '{row,permissions}') ?| ARRAY['review','use_memory'])
      ) THEN RAISE check_violation; END IF;
      v_base := v_base || jsonb_build_array(v_entry);
    END IF;
  END LOOP;
  v_result := work_private.work_commit_v2(p_user,p_revision,p_items,v_base,p_board,p_deadline);
  IF v_result->'ok' IS DISTINCT FROM 'true'::jsonb OR v_memory = '[]'::jsonb THEN RETURN v_result; END IF;
  PERFORM memory_id FROM public.work_agent_memories WHERE user_id=p_user
    AND memory_id IN (SELECT value #>> '{row,memory_id}' FROM jsonb_array_elements(v_memory))
    ORDER BY memory_id FOR UPDATE;
  FOR v_entry IN SELECT value FROM jsonb_array_elements(v_memory) LOOP
    v_id := work_private.write_memory(p_user,v_entry,p_enabled);
    v_ids := array_append(v_ids,v_id);
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM public.work_agent_memories m WHERE m.user_id=p_user AND m.memory_id=ANY(v_ids) AND (
      (m.state IN ('candidate','confirmed') AND NOT EXISTS (
        SELECT 1 FROM public.work_memory_sources s WHERE s.user_id=p_user AND s.memory_id=m.memory_id
      )) OR EXISTS (
        SELECT 1 FROM public.work_memory_sources s WHERE s.user_id=p_user AND s.memory_id=m.memory_id
          AND (s.memory_revision<>m.revision OR m.content IS NULL)
      ) OR EXISTS (
        SELECT 1 FROM public.work_memory_shares h WHERE h.user_id=p_user AND h.memory_id=m.memory_id
          AND (h.memory_revision<>m.revision OR m.state<>'confirmed')
      )
    )
  ) THEN RAISE check_violation; END IF;
  IF p_deadline IS NOT NULL AND p_deadline <= clock_timestamp() THEN RAISE SQLSTATE 'P1003'; END IF;
  RETURN v_result;
EXCEPTION
  WHEN SQLSTATE 'P1003' THEN RETURN jsonb_build_object('ok',false,'code','EXPIRED');
  WHEN data_exception OR integrity_constraint_violation OR no_data_found OR too_many_rows THEN
    RETURN jsonb_build_object('ok',false,'code','REVISION_CHANGED');
END;
$commit$;
REVOKE ALL ON FUNCTION work_private.work_commit_v3(uuid,bigint,jsonb,jsonb,jsonb,timestamptz,boolean)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION work_private.keep_agent_role()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $role$
BEGIN
  IF EXISTS (SELECT 1 FROM public.work_agent_bindings WHERE user_id=NEW.user_id AND agent_id=NEW.agent_id) THEN
    RAISE check_violation;
  END IF;
  RETURN NEW;
END;
$role$;
REVOKE ALL ON FUNCTION work_private.keep_agent_role() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER work_keep_agent_role
  AFTER UPDATE OF role ON public.work_agents FOR EACH ROW
  WHEN (OLD.role IS DISTINCT FROM NEW.role) EXECUTE FUNCTION work_private.keep_agent_role();

CREATE OR REPLACE FUNCTION work_private.check_review_output()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $kind$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.work_agent_runs r WHERE r.user_id=NEW.user_id AND r.run_id=NEW.run_id
      AND (r.operation='review')=(NEW.kind='review')
  ) THEN RAISE check_violation; END IF;
  RETURN NEW;
END;
$kind$;
REVOKE ALL ON FUNCTION work_private.check_review_output() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER work_check_review_output
  AFTER INSERT OR UPDATE OF kind ON public.work_agent_outputs FOR EACH ROW EXECUTE FUNCTION work_private.check_review_output();

CREATE OR REPLACE FUNCTION work_private.close_deleted_task()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $close$
DECLARE
  v_at timestamptz := clock_timestamp();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.work_agent_bindings WHERE user_id=OLD.user_id AND task_id=OLD.id)
      AND NOT EXISTS (SELECT 1 FROM public.work_input_grants WHERE user_id=OLD.user_id AND task_id=OLD.id) THEN
    RETURN NEW;
  END IF;
  PERFORM 1 FROM public.work_agent_limits WHERE user_id=OLD.user_id FOR UPDATE NOWAIT;
  UPDATE public.work_agent_bindings SET status='revoked',revision=revision+1,updated_at=v_at
    WHERE user_id=OLD.user_id AND task_id=OLD.id AND status<>'revoked';
  DELETE FROM public.work_agent_sources WHERE user_id=OLD.user_id AND task_id=OLD.id;
  DELETE FROM public.work_memory_shares WHERE user_id=OLD.user_id AND task_id=OLD.id;
  DELETE FROM public.work_memory_sources s USING public.work_agent_memories m
    WHERE s.user_id=OLD.user_id AND m.user_id=s.user_id AND m.memory_id=s.memory_id AND m.task_id=OLD.id;
  UPDATE public.work_agent_memories SET state='revoked',reason='TASK_DELETED',content=NULL,allow_model_use=false,
    decision_key=NULL,confirmed_by=NULL,confirmed_at=NULL,revision=revision+1,updated_at=v_at
    WHERE user_id=OLD.user_id AND task_id=OLD.id AND state IN ('candidate','confirmed','stale');
  UPDATE public.work_agent_runs
    SET status=CASE WHEN status='running' THEN 'discarded' ELSE 'cancelled' END,revision=revision+1,
        lease_id=NULL,lease_until=NULL,finished_at=v_at,cancel_requested_at=coalesce(cancel_requested_at,v_at),
        scope=scope-'notification',prompt=NULL,reason='TASK_DELETED',updated_at=v_at
    WHERE user_id=OLD.user_id AND task_id=OLD.id AND status IN ('queued','claimed','running');
  UPDATE public.work_agent_outputs o SET state='revoked',body=NULL,evidence='[]'::jsonb,updated_at=v_at
    FROM public.work_agent_runs r WHERE o.user_id=OLD.user_id AND r.user_id=o.user_id AND r.run_id=o.run_id
      AND r.task_id=OLD.id;
  DELETE FROM public.work_input_grants WHERE user_id=OLD.user_id AND task_id=OLD.id;
  UPDATE public.work_agent_limits
    SET revision=revision+1,updated_at=v_at,(queued_count,active_run_id)=(
      SELECT count(*) FILTER (WHERE status='queued'),min(run_id) FILTER (WHERE status IN ('claimed','running'))
      FROM public.work_agent_runs WHERE user_id=OLD.user_id AND status IN ('queued','claimed','running')
    )
    WHERE user_id=OLD.user_id;
  RETURN NEW;
EXCEPTION
  WHEN lock_not_available THEN
    RAISE EXCEPTION 'Concurrent work change. Retry task deletion.' USING ERRCODE='40001';
END;
$close$;
REVOKE ALL ON FUNCTION work_private.close_deleted_task() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER work_close_deleted_task
  AFTER UPDATE OF deleted_at ON public.unified_items FOR EACH ROW
  WHEN (OLD.item_type='task' AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION work_private.close_deleted_task();

CREATE OR REPLACE FUNCTION public.work_commit(
  p_user uuid, p_revision bigint, p_items jsonb, p_changes jsonb, p_board jsonb,
  p_deadline timestamptz DEFAULT NULL
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' SET timezone = 'UTC'
AS $rpc$
  SELECT work_private.work_commit_v3(p_user,p_revision,p_items,p_changes,p_board,p_deadline,true);
$rpc$;
REVOKE ALL ON FUNCTION public.work_commit(uuid,bigint,jsonb,jsonb,jsonb,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.work_commit(uuid,bigint,jsonb,jsonb,jsonb,timestamptz) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
