import argparse
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import json
from pathlib import Path
import re
import sys


DRY_RUN = True
PREFLIGHT = Path.cwd() / "workspace/2026-12/2026-12-15/work-agent-preflight/verify_postgres.py"
UP = Path.cwd() / "supabase/migrations/20261219_work_local_card.sql"

SEED = """
INSERT INTO auth.users VALUES (gen_random_uuid());
INSERT INTO public.unified_items(user_id,id,source,title,item_type,content)
SELECT id,'task','manual','T','task','T' FROM auth.users
UNION ALL SELECT id,'source','manual','S','document','Excerpt' FROM auth.users;
INSERT INTO public.unified_items(user_id,id,source,title,item_type,source_ref,ai_policy,attributes)
SELECT id,'board','manual','B','note','task','disabled',
  '{"workCanvas":{"schema":1,"taskId":"task","title":"B","createdAt":"2026-12-15T00:00:00Z",
    "updatedAt":"2026-12-15T00:00:00Z","events":[],"links":[],
    "cards":[{"id":"link","kind":"link","itemId":"source","title":"S","body":"","x":32,"y":32}]}}'
FROM auth.users;
INSERT INTO public.work_agents(user_id,agent_id,name,role,executor,status,revision)
SELECT id,'agent','W','writer','kanana','active',1 FROM auth.users;
INSERT INTO public.work_agent_bindings(user_id,task_id,agent_id,board_item_id,status,permissions,revision)
SELECT id,'task','agent','board','active','["create_document"]',1 FROM auth.users;
INSERT INTO public.work_agent_sources(user_id,task_id,agent_id,source_id,purpose,policy_version,binding_revision)
SELECT id,'task','agent','source','reference',1,1 FROM auth.users;
INSERT INTO public.work_agent_limits(user_id) SELECT id FROM auth.users;
"""

def exercise(execute, fixture):
    def sql(statement):
        return execute("SET statement_timeout='30s';\n" + statement)

    schema = (fixture.BASE / "schema.sql").read_text(encoding="utf-8")
    sql("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; "
        "CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);")
    for table in ("unified_items", "item_relations"):
        match = re.search(r"CREATE TABLE IF NOT EXISTS public\." + table + r" \(.*?\n\);", schema, re.S)
        if not match:
            raise ValueError(table)
        sql(match.group())
    for name in [*fixture.OLD, fixture.CHANGE]:
        sql((fixture.BASE / "migrations" / name).read_text(encoding="utf-8"))
    assert sql("SELECT count(*) FROM public.unified_items") == "0"
    sql(SEED)
    assert sql("SELECT count(*) FROM public.unified_items") == "3"
    sql(UP.read_text(encoding="utf-8"))
    for name in ("20261220_work_devices.sql","20261221_work_device_runs.sql"):
        sql((fixture.BASE/"migrations"/name).read_text(encoding="utf-8"))
    import uuid, time, base64, secrets
    for name in ("20261021_telegram_channel.sql","20261222_work_channel.sql"):
        sql((fixture.BASE/"migrations"/name).read_text(encoding="utf-8"))
    assert sql("SELECT count(*) FROM work_channel_bindings")=="0"
    owner=sql("SELECT id FROM auth.users LIMIT 1")
    device=str(uuid.uuid4())
    key="MCowBQYDK2VwAyEA"+base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip("=")
    sql(f"""INSERT INTO telegram_links(user_id,telegram_user_id,chat_id,display_name) VALUES ('{owner}','101','101','test');
    INSERT INTO work_agent_devices(user_id,device_id,generation,status,public_key) VALUES ('{owner}','{device}',1,'active','{key}');
    UPDATE unified_items SET privacy_scope='external_allowed',content=E'- [ ] secret\\n- [ ] second\\n- [x] done' WHERE id='source';
    """)
    base=dict(user=owner,enabledUsers=[owner],monthlyLimit=200)
    ref=dict(deviceId=device,generation=1,revision=1)
    def rpc(op,**kwargs):
        packed=json.dumps({**base,**kwargs},ensure_ascii=False).replace("'","''")
        assert op.isalpha()
        return json.loads(sql("SET ROLE service_role; SELECT public.work_channel('"+op+"','"+packed+"'::jsonb);"))
    def receive(seq, kind='open', **opts):
        return rpc("receive",actor="101",chat="101",update=seq,kind=kind,date=int(time.time()),question="fixture",**opts)
    def parallel(fn):
        with ThreadPoolExecutor(4) as pool:
            return list(pool.map(lambda _:fn(), range(4)))
    assert rpc('status')['mode']=='server'
    assert receive(1,plain=True)['state']=='claimed'
    assert receive(2,plain=False)['state']=='ready'
    fields=dict(taskId="task",alias="납품",local=True,server=True,sharing=True)
    status=rpc("save",mode="pc",revision=0,**fields)
    assert status['mode']=='pc' and status['revision']==1
    assert rpc("save",mode="pc",revision=0,**fields)['state']=='conflict'
    assert receive(3)['state']=='ready'
    assert rpc("auth",**ref)['enabled']
    assert not rpc("pull",**{**ref,'generation':2})['enabled']
    assert rpc("pull",**ref)['enabled']
    assert [i['state'] for i in parallel(lambda:receive(4,alias="납품"))].count("queued")==1
    rows=rpc("pull",**ref)["requests"]
    assert len(rows)==1 and rows[0]["kind"]=="open"
    q=rows[0]['id']
    assert rpc("result",**ref,id=q,count=3,changedAt=None)['id']==q
    assert rpc("result",**ref,id=q,count=997,changedAt=None)['id']==q
    claims=parallel(lambda:rpc("claim",id=q))
    winners=[x for x in claims if x.get('acquired')]
    assert len(winners)==1 and winners[0]['pcCount']==3 and winners[0]['serverCount']==2,[(x.get('pcCount'),x.get('serverCount')) for x in claims]
    assert 'secret' not in json.dumps(winners)
    assert rpc('finish',id=q,state='sent',messageId=91)['ok']
    assert rpc('claim',id=q)['state']=='sent'
    assert receive(5,kind="done",reply=92)['state']=='done'
    assert receive(6,kind="done",reply=91)['state']=='queued'
    q=rpc("pull",**ref)["requests"][0]['id']
    rpc("result",**ref,id=q,count=None,changedAt=None)
    sql("UPDATE unified_items SET ai_policy='disabled' WHERE id='source'")
    assert rpc("claim",id=q)['serverCount'] is None
    rpc('finish',id=q,state='delivery_unknown')
    assert rpc("claim",id=q)['state']=='delivery_unknown'
    assert receive(65,kind="changed",plain=True)['state']=='queued'
    retry=rpc("pull",**ref)["requests"][0]["id"]
    rpc("result",**ref,id=retry,count=None,changedAt=None)
    assert rpc("claim",id=retry)['acquired']
    assert rpc("defer",id=retry,seconds=10)['state']=='ready'
    assert "acquired" not in rpc("claim",id=retry)
    sql("UPDATE work_channel_deliveries SET retry_at=now()-interval '1 second' WHERE id='"+str(uuid.UUID(retry))+"'")
    assert rpc("claim",id=retry)['acquired']
    assert rpc("defer",id=retry,seconds=10)['state']=='failed'
    assert rpc("claim",id=retry)['state']=='failed'
    print('PASS definite rejection permits one delayed retry only')
    assert receive(7,kind="changed",plain=True)['state']=='queued'
    q=rpc("pull",**ref)["requests"][0]['id']
    rpc("result",**ref,id=q,count=None,changedAt=None)
    assert rpc("save",mode="paused",revision=1,**fields)['mode']=='paused'
    assert rpc("claim",id=q)['state']=='cancelled'
    assert not rpc("pull",**ref)['enabled']
    assert receive(8,plain=True)['state']=='ready'
    assert rpc("save",mode="server",revision=2,**fields)['mode']=='server'
    assert receive(4,plain=True)['state']=='done'
    assert receive(9,plain=True,reply=91)['state']=='done'
    assert sql("SELECT count(*) FROM telegram_events")=="1"
    print('PASS server & PC scopes, duplicate update, 4 concurrent claims, reply references, pause, revocation, no general AI history')
    assert rpc("save",mode="pc",revision=3,**fields)['mode']=='pc'
    ref.update(revision=4)
    sql("UPDATE work_device_limits SET pulls=160,auth=0,submissions=0,sends=0")
    assert rpc('pull',**ref)['warning']
    sql("UPDATE work_device_limits SET pulls=200")
    assert not rpc('pull',**ref)['enabled']
    sql("UPDATE work_device_limits SET pulls=0")
    assert not rpc('pull',**ref,enabledUsers=[])['enabled']
    assert not rpc('pull',**ref,monthlyLimit=0)['enabled']
    print("PASS monthly limit and absent consent")
    sql("UPDATE work_device_limits SET pulls=5")
    assert receive(100,monthlyLimit=8,plain=True)['state']=='ready'
    assert receive(101,plain=True)['state']=='queued'
    for update in range(102,112):
        receive(update,kind="status",plain=False)
    receive(112,kind="cancel",plain=False)
    assert sql("SELECT count(*) FROM work_channel_requests WHERE state='waiting'")=="0"
    rpc('save',mode='server',revision=4,**fields)
    sql("UPDATE telegram_events SET status='sent',lease_until=NULL,reply='old server answer'")
    import hashlib
    digest=hashlib.sha256(b'old server answer').hexdigest()
    assert receive(113,plain=True,reply=901,replyHash=digest)['state']=='claimed'
    print("PASS cancellation during throttling, budget reserve, verified normal replies")
    sql("SELECT telegram_unlink('"+owner+"')")
    assert rpc('pull',**ref)['state']=='unlinked'
    assert sql("SELECT count(*) FROM work_channel_deliveries")=="0"
    sql("INSERT INTO telegram_links(user_id,telegram_user_id,chat_id,display_name) VALUES ('"+owner+"','101','101','test')")
    assert rpc('status')['mode']=='paused'
    assert not rpc('pull',**ref)['enabled']
    plan=sql("EXPLAIN (ANALYZE,FORMAT JSON) SELECT id FROM work_channel_requests WHERE link_id=gen_random_uuid() AND state='waiting' ORDER BY created_at LIMIT 5".replace('gen_random_uuid()',"'"+device+"'::uuid"))
    item=json.loads(plan)[0]
    print('queue plan',item['Plan']['Plans'][0]['Node Type'],item['Execution Time'])
    sql((fixture.BASE/'rollback'/'20261222_work_channel.sql').read_text(encoding="utf-8"))
    assert sql("SELECT to_regclass('public.work_channel_deliveries') IS NULL")=='t'
    print('PASS unlink, relink and rollback')

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--pg-bin", type=Path)
    parser.add_argument("--run", action="store_true")
    args = parser.parse_args()
    DRY_RUN = not args.run
    if DRY_RUN:
        print("Dry run. Zero existing DB targets. --run --pg-bin DIR creates one disposable loopback cluster.")
    else:
        if not __debug__ or not args.pg_bin or not args.pg_bin.is_dir():
            parser.error("Enable assertions and supply --pg-bin DIR")
        if not PREFLIGHT.is_file():
            parser.error("Run from the CoffeeTide development tree root")
        sys.dont_write_bytecode = True
        spec = importlib.util.spec_from_file_location("preflight", PREFLIGHT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.exercise = lambda execute: exercise(execute, module)
        module.run(args.pg_bin.resolve())
