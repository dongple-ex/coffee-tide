BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS work_private.watch_gate (
  singleton boolean PRIMARY KEY CHECK (singleton),
  generation bigint NOT NULL CHECK (generation > 0),
  enabled boolean NOT NULL
);
REVOKE ALL ON work_private.watch_gate FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO work_private.watch_gate AS g (singleton,generation,enabled) VALUES (true,1,true)
ON CONFLICT (singleton) DO UPDATE SET enabled=true,generation=g.generation+1 WHERE NOT g.enabled;

CREATE TABLE IF NOT EXISTS public.work_agent_watches (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  rule_id text NOT NULL CHECK (btrim(rule_id) <> '' AND length(rule_id) <= 240),
  task_id text NOT NULL,
  board_item_id text NOT NULL,
  agent_id text NOT NULL,
  source_id text NOT NULL,
  type text NOT NULL CHECK (type='source_revision'),
  selector jsonb NOT NULL CHECK (selector IN ('["content"]'::jsonb,'["title","content"]'::jsonb)),
  action text NOT NULL CHECK (action='notify'),
  status text NOT NULL CHECK (status IN ('active','paused','retired','revoked')),
  revision bigint NOT NULL CHECK (revision > 0),
  binding_revision bigint NOT NULL CHECK (binding_revision > 0),
  agent_revision bigint NOT NULL CHECK (agent_revision > 0),
  last_source_version bigint NOT NULL CHECK (last_source_version > 0),
  last_fingerprint text NOT NULL CHECK (last_fingerprint ~ '^[0-9a-f]{64}$'),
  last_attempt_at timestamptz NOT NULL,
  last_success_at timestamptz NOT NULL,
  last_error text CHECK (last_error ~ '^[A-Z][A-Z0-9_]{0,79}$'),
  gap boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id,rule_id),
  FOREIGN KEY (user_id,task_id,agent_id) REFERENCES public.work_agent_bindings(user_id,task_id,agent_id) ON DELETE CASCADE,
  FOREIGN KEY (user_id,board_item_id) REFERENCES public.unified_items(user_id,id) ON DELETE CASCADE,
  FOREIGN KEY (user_id,source_id) REFERENCES public.unified_items(user_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS work_agent_watches_source_idx ON public.work_agent_watches(user_id,status,source_id,rule_id);
CREATE INDEX IF NOT EXISTS work_agent_watches_task_idx ON public.work_agent_watches(user_id,task_id,agent_id,rule_id);
CREATE INDEX IF NOT EXISTS work_agent_watches_board_idx ON public.work_agent_watches(user_id,board_item_id);
CREATE INDEX IF NOT EXISTS work_agent_watches_resume_idx ON public.work_agent_watches(user_id,rule_id) WHERE status='active';

CREATE TABLE IF NOT EXISTS public.work_agent_decisions (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_key text NOT NULL CHECK (event_key ~ '^[0-9a-f]{64}$'),
  rule_id text NOT NULL,
  rule_revision bigint NOT NULL CHECK (rule_revision > 0),
  board_item_id text NOT NULL,
  agent_id text NOT NULL,
  source_id text NOT NULL,
  source_version bigint NOT NULL CHECK (source_version > 0),
  decision text NOT NULL CHECK (decision IN ('ignored','notified')),
  reason text NOT NULL CHECK (reason ~ '^[A-Z][A-Z0-9_]{0,79}$'),
  policy_version bigint NOT NULL CHECK (policy_version > 0),
  observed_at timestamptz NOT NULL,
  run_id text CHECK (run_id IS NULL),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id,event_key),
  UNIQUE (user_id,rule_id,rule_revision,source_id,source_version),
  FOREIGN KEY (user_id,rule_id) REFERENCES public.work_agent_watches(user_id,rule_id) ON DELETE CASCADE,
  FOREIGN KEY (user_id,source_id) REFERENCES public.unified_items(user_id,id) ON DELETE CASCADE,
  FOREIGN KEY (user_id,board_item_id) REFERENCES public.unified_items(user_id,id) ON DELETE CASCADE,
  FOREIGN KEY (user_id,agent_id) REFERENCES public.work_agents(user_id,agent_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS work_agent_decisions_age_idx ON public.work_agent_decisions(user_id,created_at,event_key);
CREATE INDEX IF NOT EXISTS work_agent_decisions_source_idx ON public.work_agent_decisions(user_id,source_id);

CREATE TABLE IF NOT EXISTS public.work_alerts (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  alert_id uuid NOT NULL,
  event_key text NOT NULL,
  task_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('unread','read','dismissed')),
  revision bigint NOT NULL CHECK (revision > 0),
  from_version bigint NOT NULL CHECK (from_version > 0),
  to_version bigint NOT NULL CHECK (to_version > from_version),
  read_at timestamptz,
  dismissed_at timestamptz,
  affected_memory_ids jsonb NOT NULL CHECK (jsonb_typeof(affected_memory_ids)='array'
    AND NOT jsonb_path_exists(affected_memory_ids, '$[*] ? (@.type() != "string")')),
  gap boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id,alert_id),
  UNIQUE (user_id,event_key),
  FOREIGN KEY (user_id,event_key) REFERENCES public.work_agent_decisions(user_id,event_key) ON DELETE CASCADE,
  FOREIGN KEY (user_id,task_id) REFERENCES public.unified_items(user_id,id) ON DELETE CASCADE,
  CHECK ((state='unread' AND revision=1 AND read_at IS NULL AND dismissed_at IS NULL)
      OR (state='read' AND revision=2 AND read_at IS NOT NULL AND dismissed_at IS NULL)
      OR (state='dismissed' AND dismissed_at IS NOT NULL AND
        ((revision=2 AND read_at IS NULL) OR (revision=3 AND read_at IS NOT NULL))))
);
CREATE INDEX IF NOT EXISTS work_alerts_state_idx ON public.work_alerts(user_id,task_id,state,created_at DESC,alert_id DESC);
CREATE INDEX IF NOT EXISTS work_alerts_list_idx ON public.work_alerts(user_id,task_id,created_at DESC,alert_id DESC);

ALTER TABLE public.work_agent_watches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_agent_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.work_agent_watches, public.work_agent_decisions, public.work_alerts
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.work_agent_watches, public.work_agent_decisions, public.work_alerts TO service_role;

CREATE OR REPLACE FUNCTION work_private.watch_linked(p_attributes jsonb,p_source text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = ''
AS $link$
  SELECT EXISTS (
    SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_attributes #> '{workCanvas,cards}')='array'
      THEN p_attributes #> '{workCanvas,cards}' ELSE '[]'::jsonb END) AS card
    WHERE card->>'kind'='link' AND card->>'itemId'=p_source AND coalesce(card->>'archived','false')='false'
      AND card->>'asset' IS NULL AND card->>'document' IS NULL
  );
$link$;
REVOKE ALL ON FUNCTION work_private.watch_linked(jsonb,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION work_private.watch_source_ok(s public.unified_items)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = ''
AS $source$
  SELECT s.deleted_at IS NULL AND s.ai_policy='cloud_allowed' AND s.privacy_scope IN ('cloud_private','external_allowed')
    AND s.item_type IN ('note','reference','document') AND coalesce(s.content,'') ~ '[^[:space:]]'
    AND NOT (coalesce(s.attributes,'{}'::jsonb) ? 'workCanvas') AND coalesce(s.attributes->>'storage','') NOT IN ('local','local_indexeddb')
    AND coalesce(s.attributes->>'localOnly','false')='false'
    AND coalesce(s.attributes->>'allowDerivatives','true')<>'false'
    AND coalesce(s.attributes->>'workAgentRunId','')='' AND coalesce(s.attributes->>'derivedFrom','')=''
    AND coalesce(s.attributes->>'originId','')='' AND coalesce(s.attributes->>'sourceItemId','')='';
$source$;
REVOKE ALL ON FUNCTION work_private.watch_source_ok(public.unified_items) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION work_private.check_watch(w public.work_agent_watches,p_items jsonb)
RETURNS bigint LANGUAGE plpgsql SET search_path = ''
AS $check$
DECLARE
  v_policy bigint;
  v_hash text;
BEGIN
  IF (SELECT count(*) FROM jsonb_array_elements(p_items) WHERE value->>'id' IN (w.task_id,w.board_item_id,w.source_id)) <> 3 THEN
    RAISE check_violation;
  END IF;
  SELECT a.policy_version,
    encode(sha256(convert_to('['||CASE WHEN w.selector ? 'title' THEN '["title",'||to_json(coalesce(s.title,''))::text||'],' ELSE '' END||
      '["content",'||to_json(coalesce(s.content,''))::text||']]','UTF8')),'hex')
    INTO STRICT v_policy,v_hash
    FROM public.work_agent_bindings b JOIN public.work_agents ag USING (user_id,agent_id)
    JOIN public.work_agent_sources a USING (user_id,task_id,agent_id)
    JOIN public.unified_items t ON t.user_id=b.user_id AND t.id=b.task_id
    JOIN public.unified_items i ON i.user_id=b.user_id AND i.id=b.board_item_id
    JOIN public.unified_items s ON s.user_id=b.user_id AND s.id=a.source_id
    WHERE b.user_id=w.user_id AND b.task_id=w.task_id AND b.agent_id=w.agent_id AND b.board_item_id=w.board_item_id
      AND b.status='active' AND b.revision=w.binding_revision AND b.permissions ? 'observe'
      AND ag.status='active' AND ag.revision=w.agent_revision
      AND a.source_id=w.source_id AND a.binding_revision=w.binding_revision AND a.policy_version=1 AND a.purpose IN ('reference','both')
      AND t.deleted_at IS NULL AND t.item_type='task' AND coalesce(t.status,'pending')='pending'
      AND t.ai_policy='cloud_allowed' AND t.privacy_scope IN ('cloud_private','external_allowed')
      AND NOT (coalesce(t.attributes,'{}'::jsonb) ? 'workCanvas') AND i.deleted_at IS NULL AND i.ai_policy='disabled' AND i.privacy_scope='cloud_private'
      AND i.attributes #>> '{workCanvas,taskId}'=w.task_id AND i.attributes #> '{workCanvas,schema}'='1'::jsonb
      AND work_private.watch_linked(i.attributes,w.source_id) AND work_private.watch_source_ok(s)
      AND s.version=w.last_source_version;
  IF w.last_fingerprint IS DISTINCT FROM v_hash THEN RAISE check_violation; END IF;
  RETURN v_policy;
END;
$check$;
REVOKE ALL ON FUNCTION work_private.check_watch(public.work_agent_watches,jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION work_private.write_watch(p_user uuid,p_items jsonb,p_watch jsonb,p_decision jsonb,p_alert jsonb)
RETURNS void LANGUAGE plpgsql SET search_path = ''
AS $watch$
DECLARE
  w public.work_agent_watches%ROWTYPE;
  prev public.work_agent_watches%ROWTYPE;
  d public.work_agent_decisions%ROWTYPE;
  n public.work_alerts%ROWTYPE;
  v_new boolean;
  v_advance boolean := false;
  v_policy bigint;
  v_changed boolean;
  v_key text;
BEGIN
  IF p_watch - ARRAY['rule_id','task_id','board_item_id','agent_id','source_id','type','selector','action','status',
    'revision','binding_revision','agent_revision','last_source_version','last_fingerprint','last_attempt_at','last_success_at',
    'last_error','gap'] <> '{}'::jsonb THEN RAISE check_violation; END IF;
  SELECT * INTO w FROM jsonb_populate_record(NULL::public.work_agent_watches,p_watch);
  w.user_id := p_user;
  SELECT * INTO prev FROM public.work_agent_watches WHERE user_id=p_user AND rule_id=w.rule_id FOR UPDATE;
  v_new := NOT FOUND;
  IF v_new THEN
    IF w.revision<>1 OR w.status<>'active' OR w.gap OR w.last_error IS NOT NULL THEN RAISE check_violation; END IF;
  ELSIF prev.task_id<>w.task_id OR prev.status IN ('revoked','retired') THEN
    RAISE check_violation;
  ELSIF w.revision=prev.revision THEN
    IF prev.status<>'active' OR w.status<>'active' OR
      (prev.agent_id,prev.board_item_id,prev.source_id,prev.selector,prev.binding_revision,prev.agent_revision)
      IS DISTINCT FROM (w.agent_id,w.board_item_id,w.source_id,w.selector,w.binding_revision,w.agent_revision)
      OR w.last_source_version<prev.last_source_version
      OR (w.last_source_version=prev.last_source_version AND w.last_fingerprint<>prev.last_fingerprint)
      OR (w.last_error IS NOT NULL AND (w.last_source_version,w.last_success_at,w.gap)
        IS DISTINCT FROM (prev.last_source_version,prev.last_success_at,prev.gap)) THEN
      RAISE check_violation;
    END IF;
    v_advance := w.last_source_version>prev.last_source_version;
  ELSIF w.revision<>prev.revision+1 OR NOT w.gap THEN
    RAISE check_violation;
  ELSIF w.status='active' THEN
    IF w.last_error IS NOT NULL OR (prev.status='active' AND
      (w.agent_id,w.board_item_id,w.source_id,w.selector,w.binding_revision,w.agent_revision)
      IS NOT DISTINCT FROM (prev.agent_id,prev.board_item_id,prev.source_id,prev.selector,prev.binding_revision,prev.agent_revision))
    THEN RAISE check_violation; END IF;
  ELSIF w.status=prev.status OR
    (w.agent_id,w.board_item_id,w.source_id,w.selector,w.binding_revision,w.agent_revision,
      w.last_source_version,w.last_fingerprint,w.last_success_at)
    IS DISTINCT FROM (prev.agent_id,prev.board_item_id,prev.source_id,prev.selector,prev.binding_revision,prev.agent_revision,
      prev.last_source_version,prev.last_fingerprint,prev.last_success_at) THEN
    RAISE check_violation;
  END IF;
  IF w.status='active' AND w.last_error IS NULL THEN
    v_policy := work_private.check_watch(w,p_items);
  END IF;
  IF NOT v_advance AND (p_decision IS NOT NULL OR p_alert IS NOT NULL) THEN RAISE check_violation; END IF;
  IF v_advance THEN
    IF p_decision IS NULL OR p_decision - ARRAY['event_key','rule_id','rule_revision','source_id','source_version',
      'decision','reason','policy_version','observed_at','run_id'] <> '{}'::jsonb THEN RAISE check_violation; END IF;
    SELECT * INTO d FROM jsonb_populate_record(NULL::public.work_agent_decisions,p_decision);
    v_changed := prev.last_fingerprint<>w.last_fingerprint;
    v_key := encode(sha256(convert_to('['||to_json(p_user::text)::text||','||to_json(w.rule_id)::text||','||
      w.revision::text||','||to_json(w.source_id)::text||','||w.last_source_version::text||']','UTF8')),'hex');
    IF (d.event_key,d.rule_id,d.rule_revision,d.source_id,d.source_version,d.policy_version)
        IS DISTINCT FROM (v_key,w.rule_id,w.revision,w.source_id,w.last_source_version,v_policy)
      OR d.decision IS DISTINCT FROM (CASE WHEN v_changed THEN 'notified' ELSE 'ignored' END)
      OR d.reason IS DISTINCT FROM (CASE WHEN v_changed THEN 'FIELDS_CHANGED' ELSE 'FIELDS_UNCHANGED' END)
      OR v_changed<>(p_alert IS NOT NULL)
      OR w.gap IS DISTINCT FROM (w.last_source_version-prev.last_source_version>1
        OR w.last_success_at-prev.last_success_at>interval '30 days') THEN
      RAISE check_violation;
    END IF;
    INSERT INTO public.work_agent_decisions (user_id,event_key,rule_id,rule_revision,board_item_id,agent_id,source_id,
      source_version,decision,reason,policy_version,observed_at,run_id)
    VALUES (p_user,d.event_key,w.rule_id,w.revision,w.board_item_id,w.agent_id,w.source_id,
      w.last_source_version,d.decision,d.reason,v_policy,d.observed_at,d.run_id);
    IF v_changed THEN
      SELECT * INTO n FROM jsonb_populate_record(NULL::public.work_alerts,p_alert);
      IF (n.event_key,n.task_id,n.from_version,n.to_version,n.gap) IS DISTINCT FROM
          (v_key,w.task_id,prev.last_source_version,w.last_source_version,w.gap)
        OR n.state IS DISTINCT FROM 'unread'
        OR jsonb_array_length(n.affected_memory_ids)<>(SELECT count(DISTINCT m.memory_id)
          FROM jsonb_array_elements_text(n.affected_memory_ids) x
          JOIN public.work_agent_memories m ON m.user_id=p_user AND m.memory_id=x.value AND m.task_id=w.task_id)
      THEN RAISE check_violation; END IF;
      INSERT INTO public.work_alerts(user_id,alert_id,event_key,task_id,state,revision,from_version,to_version,
        read_at,dismissed_at,affected_memory_ids,gap)
      VALUES (p_user,n.alert_id,n.event_key,n.task_id,n.state,n.revision,n.from_version,n.to_version,
        n.read_at,n.dismissed_at,n.affected_memory_ids,n.gap);
    END IF;
  END IF;
  INSERT INTO public.work_agent_watches (user_id,rule_id,task_id,board_item_id,agent_id,source_id,type,selector,action,status,
    revision,binding_revision,agent_revision,last_source_version,last_fingerprint,last_attempt_at,last_success_at,last_error,gap)
  VALUES (p_user,w.rule_id,w.task_id,w.board_item_id,w.agent_id,w.source_id,w.type,w.selector,w.action,w.status,
    w.revision,w.binding_revision,w.agent_revision,w.last_source_version,w.last_fingerprint,w.last_attempt_at,w.last_success_at,w.last_error,w.gap)
  ON CONFLICT (user_id,rule_id) DO UPDATE SET
    agent_id=EXCLUDED.agent_id,board_item_id=EXCLUDED.board_item_id,source_id=EXCLUDED.source_id,selector=EXCLUDED.selector,
    status=EXCLUDED.status,revision=EXCLUDED.revision,binding_revision=EXCLUDED.binding_revision,agent_revision=EXCLUDED.agent_revision,
    last_source_version=EXCLUDED.last_source_version,last_fingerprint=EXCLUDED.last_fingerprint,last_attempt_at=EXCLUDED.last_attempt_at,
    last_success_at=EXCLUDED.last_success_at,last_error=EXCLUDED.last_error,gap=EXCLUDED.gap,updated_at=clock_timestamp();
END;
$watch$;
REVOKE ALL ON FUNCTION work_private.write_watch(uuid,jsonb,jsonb,jsonb,jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION work_private.change_alert(p_user uuid,p_alert jsonb)
RETURNS void LANGUAGE plpgsql SET search_path = ''
AS $update$
DECLARE
  a public.work_alerts%ROWTYPE;
  prev public.work_alerts%ROWTYPE;
BEGIN
  SELECT * INTO a FROM jsonb_populate_record(NULL::public.work_alerts,p_alert);
  SELECT * INTO STRICT prev FROM public.work_alerts WHERE user_id=p_user AND alert_id=a.alert_id FOR UPDATE;
  IF prev.state='dismissed' OR a.state NOT IN ('read','dismissed') OR prev.state=a.state OR a.revision<>prev.revision+1
    OR (prev.read_at IS NOT NULL AND a.read_at IS DISTINCT FROM prev.read_at)
    OR (a.event_key,a.task_id,a.from_version,a.to_version,a.affected_memory_ids,a.gap)
      IS DISTINCT FROM (prev.event_key,prev.task_id,prev.from_version,prev.to_version,prev.affected_memory_ids,prev.gap) THEN
    RAISE check_violation;
  END IF;
  UPDATE public.work_alerts SET state=a.state,revision=a.revision,read_at=a.read_at,dismissed_at=a.dismissed_at,
    updated_at=clock_timestamp() WHERE user_id=p_user AND alert_id=a.alert_id;
END;
$update$;
REVOKE ALL ON FUNCTION work_private.change_alert(uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION work_private.stop_changed_watches(p_user uuid)
RETURNS void LANGUAGE sql SET search_path = ''
AS $invalidate$
  WITH changed AS (
    SELECT w.rule_id,
      CASE WHEN b.status='revoked' OR NOT b.permissions ? 'observe' OR b.board_item_id<>w.board_item_id
                OR s.source_id IS NULL OR s.purpose NOT IN ('reference','both') THEN 'revoked'
           WHEN a.status<>'active' OR b.status<>'active' OR w.agent_revision<>a.revision OR w.binding_revision<>b.revision
                OR s.binding_revision<>b.revision THEN 'paused' END AS next_state
    FROM public.work_agent_watches w JOIN public.work_agent_bindings b USING (user_id,task_id,agent_id)
    JOIN public.work_agents a USING (user_id,agent_id)
    LEFT JOIN public.work_agent_sources s USING (user_id,task_id,agent_id,source_id)
    WHERE w.user_id=p_user AND w.status IN ('active','paused')
  )
  UPDATE public.work_agent_watches w SET status=c.next_state,revision=w.revision+1,gap=true,
    last_error='ASSIGNMENT_CHANGED',updated_at=clock_timestamp()
  FROM changed c WHERE w.user_id=p_user AND w.rule_id=c.rule_id AND w.status<>c.next_state;
$invalidate$;
REVOKE ALL ON FUNCTION work_private.stop_changed_watches(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION work_private.watch_item_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $stop$
DECLARE
  v_at timestamptz := clock_timestamp();
  v_task text;
  v_board boolean;
  v_source boolean;
BEGIN
  v_task := CASE WHEN NEW.deleted_at IS NOT NULL OR NEW.item_type<>'task' OR NEW.ai_policy<>'cloud_allowed'
        OR NEW.privacy_scope NOT IN ('cloud_private','external_allowed') OR NEW.attributes ? 'workCanvas' THEN 'revoked'
      WHEN coalesce(NEW.status,'pending')<>'pending' THEN 'paused' END;
  v_board := NEW.deleted_at IS NOT NULL OR NEW.ai_policy<>'disabled' OR NEW.privacy_scope<>'cloud_private'
    OR NEW.attributes #> '{workCanvas,schema}' IS DISTINCT FROM '1'::jsonb;
  v_source := NOT work_private.watch_source_ok(NEW);
  IF NOT EXISTS (
    SELECT 1 FROM public.work_agent_watches w WHERE w.user_id=NEW.user_id AND w.status IN ('active','paused')
      AND ((w.task_id=NEW.id AND w.status<>v_task)
        OR (w.source_id=NEW.id AND v_source)
        OR (w.board_item_id=NEW.id AND (v_board OR NEW.attributes #>> '{workCanvas,taskId}' IS DISTINCT FROM w.task_id
          OR NOT work_private.watch_linked(NEW.attributes,w.source_id))))
  ) AND NOT (OLD.item_type='task' AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.work_alerts WHERE user_id=NEW.user_id AND task_id=NEW.id)) THEN RETURN NEW; END IF;
  PERFORM 1 FROM public.work_agent_limits WHERE user_id=NEW.user_id FOR UPDATE NOWAIT;
  UPDATE public.work_agent_watches w
    SET status=CASE WHEN w.task_id=NEW.id THEN v_task ELSE 'revoked' END,revision=w.revision+1,gap=true,
        last_error=CASE WHEN w.task_id=NEW.id THEN 'TASK_INACTIVE' ELSE 'SOURCE_FORBIDDEN' END,updated_at=v_at
    WHERE w.user_id=NEW.user_id AND w.status IN ('active','paused') AND (
      (w.task_id=NEW.id AND w.status<>v_task)
      OR (w.source_id=NEW.id AND v_source)
      OR (w.board_item_id=NEW.id AND (v_board OR NEW.attributes #>> '{workCanvas,taskId}' IS DISTINCT FROM w.task_id
        OR NOT work_private.watch_linked(NEW.attributes,w.source_id)))
    );
  IF FOUND AND NOT (OLD.item_type='task' AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) THEN
    UPDATE public.work_agent_limits SET revision=revision+1,updated_at=v_at WHERE user_id=NEW.user_id;
  END IF;
  IF OLD.item_type='task' AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
    DELETE FROM public.work_alerts WHERE user_id=NEW.user_id AND task_id=NEW.id;
  END IF;
  RETURN NEW;
EXCEPTION WHEN lock_not_available THEN
  RAISE EXCEPTION 'Concurrent watch change. Retry item update.' USING ERRCODE='40001';
END;
$stop$;
REVOKE ALL ON FUNCTION work_private.watch_item_changed() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER work_watch_item_changed
  AFTER UPDATE OF deleted_at,status,privacy_scope,ai_policy,item_type,attributes,content ON public.unified_items
  FOR EACH ROW WHEN ((OLD.deleted_at,OLD.status,OLD.privacy_scope,OLD.ai_policy,OLD.item_type,OLD.attributes,OLD.content)
    IS DISTINCT FROM (NEW.deleted_at,NEW.status,NEW.privacy_scope,NEW.ai_policy,NEW.item_type,NEW.attributes,NEW.content))
  EXECUTE FUNCTION work_private.watch_item_changed();

CREATE OR REPLACE FUNCTION work_private.work_commit_v4(
  p_user uuid,p_revision bigint,p_items jsonb,p_changes jsonb,p_board jsonb,p_deadline timestamptz,p_generation bigint
) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' SET timezone = 'UTC'
AS $commit$
DECLARE
  v_entry jsonb;
  v_data jsonb;
  v_base jsonb := '[]';
  v_watch jsonb;
  v_decision jsonb;
  v_alert jsonb;
  v_cleanup text[] := ARRAY[]::text[];
  v_assign boolean := false;
  v_write boolean;
  v_result jsonb;
BEGIN
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'array' THEN RAISE check_violation; END IF;
  FOR v_entry IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
    IF v_entry->>'table' IN ('work_agent_watches','work_agent_decisions','work_alerts') THEN
      v_data := v_entry->'row';
      IF jsonb_typeof(v_data) IS DISTINCT FROM 'object' OR v_entry - ARRAY['table','row','op']<>'{}'::jsonb
        OR (v_data ? 'user_id' AND v_data->>'user_id' IS DISTINCT FROM p_user::text) THEN RAISE check_violation; END IF;
      v_data := v_data - 'user_id';
      IF v_entry->>'op'='delete' AND v_entry->>'table'='work_agent_decisions' THEN
        IF v_data - 'event_key'<>'{}'::jsonb OR jsonb_typeof(v_data->'event_key') IS DISTINCT FROM 'string'
          OR cardinality(v_cleanup)>=100 THEN RAISE check_violation; END IF;
        v_cleanup := array_append(v_cleanup,v_data->>'event_key');
        CONTINUE;
      END IF;
      IF v_entry->>'op' IS DISTINCT FROM 'put' THEN RAISE check_violation; END IF;
      v_data := v_data - ARRAY['created_at','updated_at'];
      CASE v_entry->>'table'
        WHEN 'work_agent_watches' THEN
          IF v_watch IS NOT NULL THEN RAISE check_violation; END IF;
          v_watch := v_data;
        WHEN 'work_agent_decisions' THEN
          IF v_decision IS NOT NULL THEN RAISE check_violation; END IF;
          v_decision := v_data;
        WHEN 'work_alerts' THEN
          IF v_alert IS NOT NULL OR v_data - ARRAY['alert_id','event_key','task_id','state','revision','from_version',
             'to_version','read_at','dismissed_at','affected_memory_ids','gap']<>'{}'::jsonb THEN RAISE check_violation; END IF;
          v_alert := v_data;
      END CASE;
    ELSE
      IF v_entry->>'table' IN ('work_agent_bindings','work_agents','work_agent_sources') THEN v_assign := true; END IF;
      v_base := v_base || jsonb_build_array(v_entry);
    END IF;
  END LOOP;
  v_write := v_watch IS NOT NULL OR v_decision IS NOT NULL OR v_alert IS NOT NULL;
  IF v_write THEN
    IF p_board IS NOT NULL OR (v_decision IS NOT NULL AND v_watch IS NULL) OR cardinality(v_cleanup)>0
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_base)
        WHERE value->>'table' NOT IN ('work_request_receipts','work_agent_memories','work_memory_sources','work_memory_shares')
        OR (value->>'table'='work_request_receipts' AND value #>> '{row,operation}' NOT IN ('watch','alert'))
        OR (value->>'table'='work_agent_memories' AND (value->>'op'<>'put' OR value #>> '{row,state}' NOT IN ('stale','revoked','expired')))
        OR (value->>'table'='work_memory_shares' AND value->>'op'<>'delete'))
    THEN RAISE check_violation; END IF;
    IF v_watch->>'status'='active' THEN
      PERFORM 1 FROM work_private.watch_gate WHERE singleton AND generation=p_generation AND enabled FOR SHARE;
      IF NOT FOUND THEN RAISE check_violation; END IF;
    END IF;
  END IF;
  v_result := work_private.work_commit_v3(p_user,p_revision,p_items,v_base,p_board,p_deadline,true);
  IF v_result->'ok' IS DISTINCT FROM 'true'::jsonb THEN RETURN v_result; END IF;
  IF v_assign THEN PERFORM work_private.stop_changed_watches(p_user); END IF;
  IF v_watch IS NOT NULL THEN
    PERFORM work_private.write_watch(p_user,p_items,v_watch,v_decision,v_alert);
  ELSIF v_alert IS NOT NULL THEN
    PERFORM work_private.change_alert(p_user,v_alert);
  ELSIF cardinality(v_cleanup)>0 THEN
    DELETE FROM public.work_agent_decisions WHERE user_id=p_user AND event_key=ANY(v_cleanup)
      AND created_at < clock_timestamp()-interval '30 days';
  END IF;
  IF p_deadline IS NOT NULL AND p_deadline<=clock_timestamp() THEN RAISE SQLSTATE 'P1004'; END IF;
  RETURN v_result;
EXCEPTION
  WHEN SQLSTATE 'P1004' THEN RETURN jsonb_build_object('ok',false,'code','EXPIRED');
  WHEN data_exception OR integrity_constraint_violation OR no_data_found OR too_many_rows THEN
    RETURN jsonb_build_object('ok',false,'code','REVISION_CHANGED');
END;
$commit$;
REVOKE ALL ON FUNCTION work_private.work_commit_v4(uuid,bigint,jsonb,jsonb,jsonb,timestamptz,bigint)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.work_commit(
  p_user uuid,p_revision bigint,p_items jsonb,p_changes jsonb,p_board jsonb,p_deadline timestamptz DEFAULT NULL
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' SET timezone = 'UTC'
AS $rpc$
  SELECT work_private.work_commit_v4(p_user,p_revision,p_items,p_changes,p_board,p_deadline,
    (SELECT generation FROM work_private.watch_gate WHERE singleton));
$rpc$;
REVOKE ALL ON FUNCTION public.work_commit(uuid,bigint,jsonb,jsonb,jsonb,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.work_commit(uuid,bigint,jsonb,jsonb,jsonb,timestamptz) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
