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
DOWN = Path.cwd() / "supabase/rollback/20261219_work_local_card.sql"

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

SNAPSHOT = r"""
SET timezone='UTC';
SELECT id AS owner FROM auth.users \gset
SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) AS items FROM public.unified_items i WHERE user_id=:'owner' \gset
SELECT ('pc-card:' || :'request') AS card, ('pc-doc:' || :'request') AS doc \gset
WITH original AS (
  SELECT id,version,attributes,attributes->'workCanvas' AS canvas
  FROM public.unified_items WHERE user_id=:'owner' AND id='board'
), addition AS (
  SELECT jsonb_build_object('id',:'card','kind','document','title',:'title','body','','x',356,'y',32,
    'document',jsonb_build_object('id',:'doc','type','doc','content',:'title','title',:'title',
      'createdAt','2026-12-15T00:00:01Z','updatedAt','2026-12-15T00:00:01Z')) AS card,
    jsonb_build_object('id',gen_random_uuid(),'cardId',:'card','at','2026-12-15T00:00:02Z',
      'label','카드 추가','actor','user') AS event
)
SELECT jsonb_build_object('id',id,'version',version,'cardId',:'card','documentId',:'doc',
  'agentId','agent','agentRevision',1,'bindingRevision',1,'policyVersion',1,
  'attributes',jsonb_set(attributes,'{workCanvas}',canvas || jsonb_build_object(
    'cards',(canvas->'cards') || jsonb_build_array(card),
    'events',(canvas->'events') || jsonb_build_array(event),'updatedAt',event->'at'))) AS proposed
FROM original CROSS JOIN addition \gset
"""
FIRST = r"""
\set title A1
\set request 11111111-1111-4111-8111-111111111111
""" + SNAPSHOT
SECOND = r"""
\set title A2
\set request 22222222-2222-4222-8222-222222222222
""" + SNAPSHOT

CALL = """
SET ROLE service_role;
SELECT public.work_commit_local_card(:'owner',:revision,:'items','[]',:'proposed',NULL);
"""

STATE = """
SELECT jsonb_build_array((SELECT revision FROM public.work_agent_limits),
  (SELECT version FROM public.unified_items WHERE id='board'),
  (SELECT jsonb_array_length(attributes #> '{workCanvas,cards}') FROM public.unified_items WHERE id='board'),
  (SELECT jsonb_array_length(attributes #> '{workCanvas,events}') FROM public.unified_items WHERE id='board'),
  (SELECT count(*) FROM public.work_agent_runs),(SELECT count(*) FROM public.work_agent_outputs),
  (SELECT count(*) FROM public.work_request_receipts),(SELECT count(*) FROM public.work_alerts));
"""


def exercise(execute, fixture):
    def sql(statement):
        return execute("SET statement_timeout='30s';\n" + statement)

    def state():
        return json.loads(sql(STATE))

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
    before = state()
    assert before == [0, 1, 1, 0, 0, 0, 0, 0]
    up, down = UP.read_text(encoding="utf-8"), DOWN.read_text(encoding="utf-8")
    sql(up)
    acl = sql("""
    SELECT string_agg(rolname,',' ORDER BY rolname) FROM pg_roles
    WHERE rolname IN ('service_role','authenticated','anon') AND has_function_privilege(rolname,
      'public.work_commit_local_card(uuid,bigint,jsonb,jsonb,jsonb,timestamptz)','EXECUTE');
    """)
    assert acl == "service_role", acl
    probe = sql("""SET ROLE service_role;
      SELECT public.work_commit_local_card(gen_random_uuid(),NULL,'[]','[]','{"probe":1}',NULL);""")
    assert json.loads(probe) == {"cardSaveVersion": 1}
    assert state() == before
    sql(down)
    assert sql("SELECT to_regprocedure('public.work_commit_local_card(uuid,bigint,jsonb,jsonb,jsonb,timestamptz)') IS NULL") == "t"
    sql(up)
    assert state() == before
    print("PASS roles, rollback, reapply, initial counts", before, flush=True)

    one = FIRST + "\n\\set revision 0\n" + CALL
    two = SECOND + "\n\\set revision 1\n" + CALL
    with ThreadPoolExecutor(2) as pool:
        responses = list(pool.map(lambda statement: json.loads(sql(statement)), [one, one]))
    assert sum(row["ok"] for row in responses) == 1
    assert [row["code"] for row in responses if not row["ok"]] == ["REVISION_CHANGED"]
    assert state() == [1, 2, 2, 1, 0, 0, 0, 0]
    print("PASS concurrent A1 requests, exactly one card and event", flush=True)

    def rejected(statement, code):
        prior = state()
        reply = json.loads(sql(statement))
        assert reply == {"ok": False, "code": code}, (code, reply.get("code"))
        assert state() == prior

    rejected(one.replace("revision 0", "revision 1"), "DOCUMENT_CHANGED")
    rejected(two.replace(",'[]',", ",'[{}]',"), "DOCUMENT_CHANGED")
    rejected(two.replace(",NULL);", ",clock_timestamp()-interval '1 second');"), "EXPIRED")
    for altered in (
        """jsonb_set(:'proposed','{attributes,workCanvas,cards,1,title}','"changed"')""",
        """jsonb_set(:'proposed','{attributes,workCanvas,events,-1,actor}','"ai"')""",
        """jsonb_set(:'proposed','{attributes,workCanvas,cards,-1,document,content}',to_jsonb(repeat('a',210001)))""",
        """jsonb_set(:'proposed','{version}','1')""",
        """jsonb_set(:'proposed','{attributes,workCanvas,events}','[]')""",
        """jsonb_set(:'proposed','{attributes,workCanvas,cards,-1,asset}','{}')""",
    ):
        rejected(two.replace(":'proposed',NULL", altered + ",NULL"), "DOCUMENT_CHANGED")
    for field in ("agentId", "bindingRevision", "agentRevision", "policyVersion"):
        invalid = "jsonb_set(:'proposed','{" + field + "}','null')"
        rejected(two.replace(":'proposed',NULL", invalid + ",NULL"), "SOURCE_CHANGED")
    for change in (
        "UPDATE public.unified_items SET ai_policy='disabled' WHERE id='source'",
        "UPDATE public.unified_items SET version=version+1 WHERE id='board'",
        "UPDATE public.work_agent_bindings SET permissions='[]' WHERE task_id='task'",
    ):
        rejected("BEGIN;\n" + two.replace("SET ROLE service_role;", change + ";\nSET ROLE service_role;") + "ROLLBACK;",
                 "SOURCE_CHANGED")
    print("PASS stale board, revoked access, expiry, duplicate ID, malformed changes and size", flush=True)
    result = json.loads(sql(two))
    assert result["ok"] and result["revision"] == 2 and result["board"]["version"] == 3
    canvas = result["board"]["attributes"]["workCanvas"]
    assert [c["document"]["content"] for c in canvas["cards"][1:]] == ["A1", "A2"]
    assert [e["cardId"] for e in canvas["events"]] == [c["id"] for c in canvas["cards"][1:]]
    after = state()
    assert after == [2, 3, 3, 2, 0, 0, 0, 0]
    sql(down)
    assert state() == after
    print("PASS A1 retained, one A2, no runs, outputs, receipts or alerts, rollback preserved counts", after)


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
