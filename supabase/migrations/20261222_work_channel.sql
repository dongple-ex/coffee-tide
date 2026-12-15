BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE public.work_channel_bindings (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  link_id uuid NOT NULL,
  device_id uuid,
  generation integer,
  mode text NOT NULL CHECK (mode IN ('server','pc','paused')),
  revision integer NOT NULL CHECK (revision > 0),
  alias text NOT NULL,
  task_id text NOT NULL,
  local_allowed boolean NOT NULL,
  server_allowed boolean NOT NULL,
  share_allowed boolean NOT NULL,
  source_ids text[] NOT NULL,
  last_seen timestamptz,
  CHECK (mode <> 'pc' OR (device_id IS NOT NULL AND generation > 0 AND alias <> '' AND task_id <> ''))
);

CREATE TABLE public.work_device_limits (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  period date NOT NULL,
  auth integer NOT NULL DEFAULT 0,
  pulls integer NOT NULL DEFAULT 0,
  submissions integer NOT NULL DEFAULT 0,
  sends integer NOT NULL DEFAULT 0,
  used integer GENERATED ALWAYS AS (auth + pulls + submissions + sends) STORED,
  PRIMARY KEY (user_id,period)
);

CREATE TABLE public.work_channel_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  link_id uuid NOT NULL REFERENCES public.telegram_links(id) ON DELETE CASCADE,
  update_id bigint NOT NULL UNIQUE,
  revision integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('open','done','changed')),
  executor text NOT NULL DEFAULT 'rules' CHECK (executor = 'rules'),
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','ready','cancelled','expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX work_channel_queue ON public.work_channel_requests(link_id,state,created_at);

CREATE TABLE public.work_channel_deliveries (
  id uuid PRIMARY KEY,
  link_id uuid NOT NULL REFERENCES public.telegram_links(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('open','done','changed','share','instructions','paused','status','cancel','offline','limit','help')),
  state text NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','sending','sent','delivery_unknown','failed','cancelled')),
  run_id text,
  local_count integer CHECK (local_count BETWEEN 0 AND 1000000),
  local_modified timestamptz,
  message_id bigint,
  tries integer NOT NULL DEFAULT 0 CHECK (tries BETWEEN 0 AND 2),
  retry_at timestamptz,
  started_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  UNIQUE (link_id,message_id)
);
CREATE INDEX work_channel_outbox ON public.work_channel_deliveries(link_id,state,created_at);

ALTER TABLE public.work_channel_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_device_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_channel_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_channel_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.work_channel_bindings, public.work_device_limits, public.work_channel_requests,
  public.work_channel_deliveries FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.work_channel_tasks(p_user uuid)
RETURNS TABLE(id text,title text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT i.id,i.title FROM public.unified_items i
    WHERE i.user_id=p_user AND i.deleted_at IS NULL AND i.item_type='task'
      AND i.ai_policy='cloud_allowed' AND i.privacy_scope IN ('cloud_private','external_allowed')
      AND NOT (i.attributes @> '{"localOnly":true}')
      AND EXISTS (SELECT 1 FROM public.work_agent_bindings b JOIN public.work_agents a USING (user_id,agent_id)
        WHERE b.user_id=i.user_id AND b.task_id=i.id AND b.status='active' AND a.status='active')
$$;

CREATE FUNCTION public.work_channel_sources(p_user uuid, p_task text)
RETURNS TABLE(id text,content text,updated_at timestamptz)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT i.id,i.content,i.updated_at
    FROM public.unified_items i
    WHERE i.user_id=p_user AND i.deleted_at IS NULL AND i.item_type IN ('document','reference','note')
      AND i.ai_policy='cloud_allowed' AND i.privacy_scope='external_allowed'
      AND NOT (i.attributes ?| ARRAY['workAgentRunId','derivedFrom','originId','sourceItemId','workCanvas'])
      AND NOT (i.attributes @> '{"localOnly":true}' OR i.attributes @> '{"allowDerivatives":false}')
      AND coalesce(i.attributes->>'storage','') NOT IN ('local','local_indexeddb')
      AND octet_length(i.content) BETWEEN 1 AND 262144
      AND NOT EXISTS (SELECT 1 FROM public.item_relations r WHERE r.user_id=i.user_id AND r.from_item_id=i.id
        AND r.relation_type='derived_from' AND r.deleted_at IS NULL)
      AND EXISTS (
        SELECT 1 FROM public.work_agent_sources s
        JOIN public.work_agent_bindings b USING(user_id,task_id,agent_id)
        JOIN public.work_agents a USING(user_id,agent_id)
        JOIN public.unified_items board ON board.user_id=b.user_id AND board.id=b.board_item_id
        WHERE s.user_id=p_user AND s.source_id=i.id AND s.task_id=p_task AND s.purpose IN ('reference','both')
          AND s.policy_version=1 AND b.revision=s.binding_revision AND b.status='active' AND a.status='active'
          AND board.deleted_at IS NULL AND board.attributes#>>'{workCanvas,taskId}'=p_task
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(board.attributes#>'{workCanvas,cards}') AS card
            WHERE card->>'kind'='link' AND card->>'itemId'=i.id AND NOT card @> '{"archived":true}'
              AND NOT card ?| ARRAY['asset','document']))
$$;

CREATE FUNCTION public.work_channel_share(p_binding public.work_channel_bindings)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('runId',r.run_id,
      'shareId',md5(jsonb_build_array(r.user_id,p_binding.link_id,p_binding.revision,r.run_id,o.revision,extract(epoch FROM o.updated_at))::text)::uuid,
      'preview',p_binding.alias || ' · 저장한 초안 1건 · ' ||
        to_char(o.updated_at AT TIME ZONE 'Asia/Seoul','YYYY-MM-DD HH24:MI') || ' · 본문과 링크 제외')
    FROM public.work_agent_runs r JOIN public.work_agent_outputs o USING(user_id,run_id)
    JOIN public.work_agent_bindings b USING(user_id,task_id,agent_id)
    JOIN public.work_agents a USING(user_id,agent_id)
    WHERE p_binding.share_allowed AND r.user_id=p_binding.user_id AND r.task_id=p_binding.task_id
      AND b.status='active' AND a.status='active' AND b.board_item_id=r.board_item_id
      AND r.status='succeeded' AND o.kind='document' AND o.state='attached'
      AND o.expires_at>now() AND o.body IS NOT NULL AND r.execution_target='device'
      AND r.scope->>'deviceId'=p_binding.device_id::text
      AND r.scope->>'deviceGeneration'=p_binding.generation::text
    ORDER BY o.updated_at DESC,r.run_id LIMIT 1
$$;

REVOKE ALL ON FUNCTION public.work_channel_tasks(uuid), public.work_channel_sources(uuid,text),
  public.work_channel_share(public.work_channel_bindings) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.work_channel(p_op text,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $channel$
DECLARE
  l public.telegram_links;
  b public.work_channel_bindings;
  d public.work_agent_devices;
  q public.work_channel_requests;
  outbox public.work_channel_deliveries;
  cap integer := (p_data->>'monthlyLimit')::integer;
  period_start date := date_trunc('month',now() AT TIME ZONE 'UTC')::date;
  consumed integer;
  awaiting integer;
  active boolean;
  linked boolean;
  allowed boolean;
  revision_no integer;
  option_mode text;
  k text;
  u bigint;
  result_id uuid;
  ts timestamptz;
  scope_ids text[] := '{}';
  share jsonb;
  jobs jsonb;
  amount integer;
  changed timestamptz;
  sender boolean;
BEGIN
  IF p_op='receive' THEN
    SELECT * INTO l FROM public.telegram_links
      WHERE telegram_user_id=p_data->>'actor' AND chat_id=p_data->>'chat' FOR UPDATE;
  ELSE
    SELECT * INTO l FROM public.telegram_links WHERE user_id=(p_data->>'user')::uuid FOR UPDATE;
  END IF;
  IF NOT FOUND THEN RETURN '{"state":"unlinked"}'; END IF;
  SELECT * INTO b FROM public.work_channel_bindings WHERE user_id=l.user_id FOR UPDATE;
  linked := coalesce(b.link_id=l.id,false);
  revision_no := coalesce(b.revision,0);
  option_mode := CASE WHEN b.user_id IS NULL THEN 'server' WHEN NOT linked THEN 'paused' ELSE b.mode END;
  allowed := coalesce((p_data->'enabledUsers') ? l.user_id::text AND cap BETWEEN 8 AND 1000000,false);

  IF p_op='receive' THEN
    u := (p_data->>'update')::bigint;
    IF EXISTS (SELECT 1 FROM public.telegram_events WHERE update_id=u AND link_id=l.id) THEN
      RETURN public.telegram_claim_event(u,l.telegram_user_id,l.chat_id,p_data->>'question');
    END IF;
    IF EXISTS (SELECT 1 FROM public.telegram_update_receipts WHERE update_id=u) THEN RETURN '{"state":"done"}'; END IF;
    IF option_mode='server' AND (p_data->>'plain')::boolean AND
      (NOT (p_data ? 'reply') OR (NOT EXISTS (
        SELECT 1 FROM public.work_channel_deliveries WHERE link_id=l.id AND message_id=(p_data->>'reply')::bigint)
        AND (b.user_id IS NULL OR EXISTS (
          SELECT 1 FROM public.telegram_events e WHERE e.link_id=l.id AND e.status='sent'
            AND e.created_at>now()-interval '1 day'
            AND encode(sha256(convert_to(left(e.reply,4000),'UTF8')),'hex')=p_data->>'replyHash')))) THEN
      RETURN public.telegram_claim_event(u,l.telegram_user_id,l.chat_id,p_data->>'question');
    END IF;
    INSERT INTO public.telegram_update_receipts(update_id) VALUES (u) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN '{"state":"done"}'; END IF;
    DELETE FROM public.telegram_update_receipts WHERE update_id IN
      (SELECT update_id FROM public.telegram_update_receipts WHERE received_at<now()-interval '7 days' ORDER BY received_at LIMIT 100);
    IF (p_data ? 'reply') AND NOT EXISTS (
      SELECT 1 FROM public.work_channel_deliveries WHERE link_id=l.id AND revision=revision_no AND state='sent'
        AND message_id=(p_data->>'reply')::bigint AND kind IN ('open','done','changed','share')) THEN
      RETURN '{"state":"done"}';
    END IF;
  END IF;

  SELECT * INTO d FROM public.work_agent_devices WHERE user_id=l.user_id AND status='active' FOR SHARE;
  SELECT used INTO consumed FROM public.work_device_limits WHERE user_id=l.user_id AND period=period_start;
  consumed := coalesce(consumed,0);
  IF p_op='save' THEN
    IF revision_no IS DISTINCT FROM (p_data->>'revision')::integer THEN RETURN '{"state":"conflict"}'; END IF;
    option_mode := p_data->>'mode';
    IF option_mode='pc' THEN
      IF NOT allowed OR consumed>=cap-2 OR d.device_id IS NULL OR NOT EXISTS
        (SELECT 1 FROM public.work_channel_tasks(l.user_id) t WHERE t.id=p_data->>'taskId')
        THEN RETURN '{"state":"denied"}'; END IF;
      IF (p_data->>'server')::boolean THEN
        SELECT coalesce(array_agg(t.id),'{}') INTO scope_ids FROM
          (SELECT id FROM public.work_channel_sources(l.user_id,p_data->>'taskId') ORDER BY id LIMIT 20) t;
      END IF;
    END IF;
    INSERT INTO public.work_channel_bindings AS old
      (user_id,link_id,device_id,generation,mode,revision,alias,task_id,local_allowed,server_allowed,share_allowed,source_ids)
      VALUES (l.user_id,l.id,d.device_id,d.generation,option_mode,revision_no+1,p_data->>'alias',p_data->>'taskId',
        (p_data->>'local')::boolean,(p_data->>'server')::boolean,(p_data->>'sharing')::boolean,scope_ids)
      ON CONFLICT (user_id) DO UPDATE SET link_id=l.id,device_id=d.device_id,generation=d.generation,
        mode=excluded.mode,revision=excluded.revision,alias=excluded.alias,task_id=excluded.task_id,
        local_allowed=excluded.local_allowed,server_allowed=excluded.server_allowed,share_allowed=excluded.share_allowed,
        source_ids=excluded.source_ids,last_seen=NULL RETURNING * INTO b;
    linked := true;
    revision_no := b.revision;
    UPDATE public.work_channel_requests SET state='cancelled' WHERE link_id=l.id AND state='waiting';
    UPDATE public.work_channel_deliveries SET state='cancelled',local_count=NULL,local_modified=NULL
      WHERE link_id=l.id AND state='ready';
  END IF;
  active := coalesce(allowed AND linked AND option_mode='pc' AND b.device_id=d.device_id AND b.generation=d.generation
    AND EXISTS (SELECT 1 FROM public.work_channel_tasks(l.user_id) t WHERE t.id=b.task_id),false);
  IF p_op IN ('status','save') THEN
    SELECT jsonb_agg(to_jsonb(t)) INTO jobs FROM
      (SELECT * FROM public.work_channel_tasks(l.user_id) ORDER BY id LIMIT 100) t;
    IF active THEN share := public.work_channel_share(b); END IF;
    RETURN jsonb_strip_nulls(jsonb_build_object(
      'mode',CASE WHEN option_mode='pc' AND NOT active THEN 'paused' ELSE option_mode END,
      'revision',revision_no,'taskId',CASE WHEN linked THEN b.task_id ELSE '' END,
      'alias',CASE WHEN linked THEN b.alias ELSE '' END,
      'local',linked AND b.local_allowed,'server',linked AND b.server_allowed,'sharing',linked AND b.share_allowed,
      'tasks',coalesce(jobs,'[]'),'used',consumed,'monthlyLimit',CASE WHEN allowed THEN cap ELSE 0 END,'share',share,
      'delivery',(SELECT CASE WHEN state='sending' AND started_at<now()-interval '1 minute' THEN 'delivery_unknown' ELSE state END
        FROM public.work_channel_deliveries WHERE link_id=l.id AND revision=revision_no ORDER BY created_at DESC LIMIT 1)))
      || jsonb_build_object('lastSeen',CASE WHEN active THEN b.last_seen END,
      'device',CASE WHEN d.device_id IS NOT NULL THEN jsonb_build_object('deviceId',d.device_id,'generation',d.generation) END);
  END IF;

  IF p_op='defer' THEN
    ts := now() + make_interval(secs => (p_data->>'seconds')::integer);
    UPDATE public.work_channel_deliveries SET
      state=CASE WHEN tries=1 AND ts<expires_at AND ts>now() THEN 'ready' ELSE 'failed' END,
      retry_at=ts,local_count=CASE WHEN tries=1 AND ts<expires_at THEN local_count END,
      local_modified=CASE WHEN tries=1 AND ts<expires_at THEN local_modified END
      WHERE id=(p_data->>'id')::uuid AND link_id=l.id AND state='sending' RETURNING * INTO outbox;
    RETURN jsonb_build_object('state',coalesce(outbox.state,'delivery_unknown'));
  END IF;
  IF p_op='finish' THEN
    UPDATE public.work_channel_deliveries SET state=p_data->>'state',message_id=(p_data->>'messageId')::bigint,
      local_count=NULL,local_modified=NULL
      WHERE id=(p_data->>'id')::uuid AND link_id=l.id AND state='sending';
    RETURN jsonb_build_object('ok',FOUND);
  END IF;

  UPDATE public.work_channel_requests SET state='expired' WHERE link_id=l.id AND state='waiting' AND expires_at<=now();
  UPDATE public.work_channel_deliveries SET state=CASE WHEN state='sending' THEN 'delivery_unknown' ELSE 'cancelled' END,
    local_count=NULL,local_modified=NULL WHERE link_id=l.id AND
    ((state='sending' AND started_at<now()-interval '1 minute') OR (state='ready' AND expires_at<=now()));
  DELETE FROM public.work_channel_requests WHERE link_id=l.id AND created_at<now()-interval '30 days';
  DELETE FROM public.work_channel_deliveries WHERE link_id=l.id AND created_at<now()-interval '30 days';

  IF p_op='receive' THEN
    k := p_data->>'kind';
    IF k='cancel' AND option_mode<>'server' THEN
      UPDATE public.work_channel_requests SET state='cancelled' WHERE link_id=l.id AND state='waiting';
      UPDATE public.work_channel_deliveries SET state='cancelled',local_count=NULL,local_modified=NULL
        WHERE link_id=l.id AND kind IN ('open','done','changed') AND state='ready';
    END IF;
    SELECT count(*) INTO awaiting FROM public.work_channel_requests WHERE link_id=l.id AND state='waiting';
    IF (SELECT count(*) FROM public.work_channel_deliveries WHERE link_id=l.id AND created_at>now()-interval '1 minute')>=10
      THEN RETURN '{"state":"done"}'; END IF;
    IF option_mode='server' THEN k := 'instructions';
    ELSIF NOT active THEN k := 'paused';
    ELSIF k IN ('status','cancel') THEN NULL;
    ELSIF k NOT IN ('open','done','changed') OR (p_data ? 'alias' AND p_data->>'alias'<>b.alias) THEN k := 'help';
    ELSIF b.last_seen IS NULL OR b.last_seen<now()-interval '30 minutes' THEN k := 'offline';
    ELSIF consumed+5+2*awaiting>cap OR awaiting>=5 OR
      (SELECT count(*) FROM public.work_channel_requests WHERE link_id=l.id AND created_at>now()-interval '1 minute')>=10 THEN k := 'limit';
    ELSE
      ts := to_timestamp((p_data->>'date')::bigint) + interval '10 minutes';
      IF ts<=now() OR ts>now()+interval '11 minutes' THEN RETURN '{"state":"done"}'; END IF;
      INSERT INTO public.work_channel_requests(link_id,update_id,revision,kind,expires_at)
        VALUES (l.id,u,revision_no,k,least(ts,now()+interval '10 minutes'));
      RETURN '{"state":"queued"}';
    END IF;
    result_id := gen_random_uuid();
    INSERT INTO public.work_channel_deliveries(id,link_id,revision,kind,expires_at)
      VALUES (result_id,l.id,revision_no,k,now()+interval '2 minutes');
    RETURN jsonb_build_object('state','ready','id',result_id,'user',l.user_id);
  END IF;

  sender := p_op='claim';
  IF sender THEN
    SELECT * INTO outbox FROM public.work_channel_deliveries WHERE link_id=l.id AND id=(p_data->>'id')::uuid FOR UPDATE;
    IF NOT FOUND THEN RETURN '{"state":"cancelled"}'; END IF;
    IF outbox.state<>'ready' OR outbox.retry_at>now() THEN RETURN jsonb_build_object('state',outbox.state); END IF;
    k := outbox.kind;
    IF k='share' AND active THEN share := public.work_channel_share(b); END IF;
    IF outbox.revision<>revision_no OR outbox.expires_at<=now() OR
       (k IN ('open','done','changed','share','status') AND NOT active) OR
       (k='share' AND (share->>'shareId' IS DISTINCT FROM outbox.id::text OR share->>'runId' IS DISTINCT FROM outbox.run_id)) THEN
      UPDATE public.work_channel_deliveries SET state='cancelled',local_count=NULL,local_modified=NULL WHERE id=outbox.id;
      RETURN '{"state":"cancelled"}';
    END IF;
  ELSE
    IF NOT active OR d.device_id IS DISTINCT FROM (p_data->>'deviceId')::uuid
      OR d.generation IS DISTINCT FROM (p_data->>'generation')::integer
      OR (p_op<>'auth' AND b.revision IS DISTINCT FROM (p_data->>'revision')::integer)
      THEN RETURN '{"enabled":false,"requests":[],"warning":false,"state":"cancelled"}'; END IF;
  END IF;

  IF active THEN
    INSERT INTO public.work_device_limits(user_id,period) VALUES (l.user_id,period_start) ON CONFLICT DO NOTHING;
    UPDATE public.work_device_limits SET
      auth=auth+(p_op='auth')::integer,pulls=pulls+(p_op='pull')::integer,
      submissions=submissions+(p_op IN ('result','share'))::integer,sends=sends+sender::integer
      WHERE user_id=l.user_id AND period=period_start AND used<cap-CASE WHEN sender THEN 0 ELSE 2 END
      RETURNING used INTO consumed;
    IF NOT FOUND THEN RETURN '{"enabled":false,"requests":[],"warning":true,"state":"cancelled"}'; END IF;
  END IF;

  IF p_op='auth' THEN RETURN '{"enabled":true}'; END IF;
  IF p_op='pull' THEN
    UPDATE public.work_channel_bindings SET last_seen=now() WHERE user_id=l.user_id;
    SELECT jsonb_agg(jsonb_build_object('id',id,'kind',kind,'expiresAt',expires_at) ORDER BY created_at)
      INTO jobs FROM public.work_channel_requests WHERE link_id=l.id AND revision=b.revision AND state='waiting' AND expires_at>now();
    RETURN jsonb_build_object('enabled',true,'monthlyLimit',cap,'revision',b.revision,'generation',b.generation,'deviceId',b.device_id,'local',b.local_allowed,'alias',b.alias,'warning',consumed*5>=cap*4,'requests',coalesce(jobs,'[]'),
      'ready',coalesce((SELECT jsonb_agg(id) FROM (SELECT id FROM public.work_channel_deliveries
        WHERE link_id=l.id AND state='ready' AND revision=b.revision AND expires_at>now() AND (retry_at IS NULL OR retry_at<=now()) ORDER BY created_at LIMIT 5) t),'[]'))
      || jsonb_strip_nulls(jsonb_build_object('share',public.work_channel_share(b)));
  END IF;
  IF p_op='result' THEN
    SELECT * INTO q FROM public.work_channel_requests WHERE link_id=l.id AND revision=b.revision
      AND id=(p_data->>'id')::uuid AND expires_at>now() FOR UPDATE;
    IF NOT FOUND OR q.state NOT IN ('waiting','ready') THEN RETURN '{"state":"cancelled"}'; END IF;
    IF q.state='waiting' THEN
      UPDATE public.work_channel_requests SET state='ready' WHERE id=q.id;
      INSERT INTO public.work_channel_deliveries(id,link_id,revision,kind,local_count,local_modified,expires_at)
        VALUES(q.id,l.id,b.revision,q.kind,
          CASE WHEN b.local_allowed AND q.kind<>'changed' THEN (p_data->>'count')::integer END,
          CASE WHEN b.local_allowed THEN (p_data->>'changedAt')::timestamptz END,q.expires_at);
    END IF;
    RETURN jsonb_build_object('state','ready','id',q.id);
  END IF;
  IF p_op='share' THEN
    share := public.work_channel_share(b);
    IF share IS NULL OR share->>'shareId' IS DISTINCT FROM p_data->>'shareId' OR share->>'runId' IS DISTINCT FROM p_data->>'runId'
      THEN RETURN '{"state":"cancelled"}'; END IF;
    result_id := (share->>'shareId')::uuid;
    INSERT INTO public.work_channel_deliveries(id,link_id,revision,kind,run_id,expires_at)
      VALUES(result_id,l.id,b.revision,'share',share->>'runId',now()+interval '10 minutes') ON CONFLICT (id) DO NOTHING;
    RETURN jsonb_build_object('state','ready','id',result_id);
  END IF;
  IF sender THEN
    IF k IN ('open','done','changed') AND b.server_allowed AND cardinality(b.source_ids)>0 THEN
      SELECT CASE WHEN count(*)=cardinality(b.source_ids) THEN
          sum(regexp_count(s.content,CASE WHEN k='open' THEN '^[ \t]*- \[ \]([ \t]|$)'
            ELSE '^[ \t]*- \[[xX]\]([ \t]|$)' END,1,'n')) END,
        CASE WHEN count(*)=cardinality(b.source_ids) THEN max(s.updated_at) END
        INTO amount,changed FROM public.work_channel_sources(l.user_id,b.task_id) s WHERE s.id=ANY(b.source_ids);
    END IF;
    UPDATE public.work_channel_deliveries SET state='sending',tries=tries+1,started_at=now() WHERE id=outbox.id;
    RETURN jsonb_build_object('state','sending','acquired',true,'chat',l.chat_id,'kind',k,'preview',share->>'preview',
      'pcCount',outbox.local_count,'pcChanged',outbox.local_modified,'serverCount',amount,'serverChanged',changed,
      'pcAllowed',b.local_allowed,'serverAllowed',b.server_allowed,'seen',b.last_seen,'time',now());
  END IF;
  RAISE invalid_parameter_value;
END;
$channel$;

REVOKE ALL ON FUNCTION public.work_channel(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.work_channel(text,jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
