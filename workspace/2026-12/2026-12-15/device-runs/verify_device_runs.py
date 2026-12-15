import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys
import uuid


DRY_RUN = True
ROOT = Path.cwd()
FOLDER = ROOT / "workspace/2026-12/2026-12-15"
MIGRATION = "20261221_work_device_runs.sql"
UP = ROOT / "supabase/migrations" / MIGRATION
DOWN = ROOT / "supabase/rollback" / MIGRATION
DEVICES = ROOT / "supabase/migrations/20261220_work_devices.sql"


def module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


DEVICE = """
INSERT INTO public.work_agent_devices(user_id,device_id,generation,status,public_key)
SELECT id,gen_random_uuid(),1,'active','MCowBQYDK2VwAyEA'||replace(gen_random_uuid()::text,'-','')||'testing1234'
FROM auth.users;
"""

ATTACH = r"""
SET timezone='UTC';
SELECT id AS owner FROM auth.users \gset
SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) AS items FROM public.unified_items i WHERE user_id=:'owner' \gset
SELECT to_jsonb(o)-ARRAY['created_at','updated_at','user_id'] AS output FROM public.work_agent_outputs o
WHERE user_id=:'owner' AND run_id=:'run' \gset
SELECT ('work-card:' || :'run') AS card, ('work-doc:' || :'run') AS doc, clock_timestamp()::text AS at \gset
WITH original AS (
  SELECT id,version,attributes,attributes->'workCanvas' AS canvas
  FROM public.unified_items WHERE user_id=:'owner' AND id='board'
), addition AS (
  SELECT jsonb_build_object('id',:'card','kind','document','title','A1','body','','x',356,'y',32,
    'document',jsonb_build_object('id',:'doc','type','doc','content',(:'output'::jsonb)->>'body','title','A1',
      'createdAt',:'at','updatedAt',:'at')) AS card
)
SELECT jsonb_build_object('id',id,'version',version,'cardId',:'card','documentId',:'doc','attachRunId',:'run',
    'attributes',jsonb_set(attributes,'{workCanvas}',canvas || jsonb_build_object(
      'cards',(canvas->'cards') || jsonb_build_array(card),'updatedAt',:'at'))) AS proposed,
  jsonb_build_array(
    jsonb_build_object('op','put','table','work_agent_outputs','row',(:'output'::jsonb)
      || jsonb_build_object('state','attached','applied_at',:'at')),
    jsonb_build_object('op','put','table','work_request_receipts','row',jsonb_build_object(
      'operation','attach','request_id',:'run','target_id',:'run','fingerprint',repeat('b',64),
      'revision',version+1,'receipt',jsonb_build_object('taskId','task','boardItemId',id,'boardVersion',version+1,
      'runId',:'run','cardId',:'card','documentId',:'doc','attachedAt',:'at')))) AS changes
FROM original CROSS JOIN addition \gset
SET ROLE service_role;
SELECT public.work_commit(:'owner',:revision,:'items',:'changes',:'proposed',NULL);
"""


def now(seconds=0):
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).isoformat(timespec="milliseconds")


def put(table, row):
    return {"table": table, "op": "put", "row": row}


def event(run, attempt, seq, kind, body=True):
    run_id = run["run_id"]
    digest = hashlib.sha256(json.dumps([attempt, seq, kind]).encode()).hexdigest()
    key = {"operation": "device_attempt", "request_id": run_id}
    receipt = dict(taskId="task", attemptId=attempt, lastSeq=seq, lastEventHash=digest, lastEventStatus=kind)
    changes = [put("work_agent_runs", run)]
    if seq > 1:
        changes.append({"table": "work_request_receipts", "op": "delete", "row": key})
    changes.append(put("work_request_receipts", dict(key, target_id=run_id, fingerprint=digest, revision=seq, receipt=receipt)))
    if kind == "result" and body:
        receipt["resultHash"] = hashlib.sha256("A1".encode()).hexdigest()
        changes.append(put("work_agent_outputs", dict(run_id=run_id, revision=1, kind="document", expires_at=now(3600),
                          provider=run["scope"]["executor"], body="A1", evidence=[], state="pending")))
    return changes


def exercise(execute, fixture, local):
    def sql(statement, expected=None):
        return execute("SET statement_timeout='30s';\n" + statement, expected)

    def state():
        return json.loads(sql(local.STATE))

    def revision():
        return int(sql("SELECT revision FROM public.work_agent_limits"))

    def commit(rev, changes, revoke=False, rollback=False):
        encoded = json.dumps(changes, ensure_ascii=True).encode().hex()
        mutate = r"""BEGIN;
        SELECT count(*) AS active FROM public.work_agent_devices WHERE status='active' \gset
        UPDATE public.work_agent_devices SET status='revoked' WHERE status='active' AND :active=1;
        """ if revoke else ("BEGIN;\n" if rollback else "")
        statement = mutate + r"""
SELECT id AS owner FROM auth.users \gset
SET ROLE service_role;
SELECT public.work_commit(:'owner',:rev,'[]',convert_from(decode(:'hex','hex'),'utf8')::jsonb,NULL,NULL);
"""
        return json.loads(sql(f"\\set rev {int(rev)}\n\\set hex {encoded}\n" + statement + ("ROLLBACK;" if revoke or rollback else "")))

    def test_transition(changes):
        prior = state()
        assert commit(prior[0], changes, rollback=True)["ok"]
        assert prior == state()

    def reject(changes, revoke=False):
        prior = state()
        reply = commit(prior[0], changes, revoke)
        assert reply["ok"] is False and state() == prior, reply.get("code")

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
    sql(local.UP.read_text(encoding="utf-8"))
    sql(DEVICES.read_text(encoding="utf-8"))
    assert sql("SELECT count(*) FROM public.unified_items") == "0"
    assert sql("SELECT count(*) FROM public.work_agent_devices") == "0"
    sql(local.SEED + DEVICE)
    assert sql("SELECT count(*) FROM public.unified_items") == "3"
    assert sql("SELECT count(*) FROM public.work_agent_devices") == "1"
    device_id = sql("SELECT device_id FROM public.work_agent_devices LIMIT 1")
    assert state() == [0, 1, 1, 0, 0, 0, 0, 0]
    base = dict(task_id="task", board_item_id="board", agent_id="agent", thread_id="thread", operation="create_document",
                status="queued", revision=1, attempt=0, available_at=now(), fingerprint="b"*64)
    scope = dict(taskId="task", boardItemId="board", agentId="agent", agentRevision=1, threadId="thread",
                 operation="create_document", excerpts=[], expectedVersions={"board": 1, "binding": 1, "policy": 1})

    def queued(executor="codex_cli"):
        return dict(base, run_id=str(uuid.uuid4()), request_id=str(uuid.uuid4()),
                    scope=dict(scope, executionTarget="device", deviceId=device_id, deviceGeneration=1, executor=executor,
                               billingMode="subscription", billingRevision=1, accountGeneration=1, confirmUnknownRemaining=False,
                               bytes=128, model="synthetic-model", preparedHash="a"*64, approvalHash="b"*64, channel="web",
                               resultMode="document", deadlineAt=now(45)))

    def run(row):
        return put("work_agent_runs", row)

    server = dict(base, run_id="legacy:server", request_id="legacy", scope=scope)
    held = dict(base, run_id="legacy:held", request_id="held", scope=dict(scope, executionTarget="device",
                deviceId=device_id, deviceGeneration=1, holdReason="needs_user_confirmation"))
    assert commit(0, [run(server), run(held)])["ok"]
    reject([run(queued())])
    before = state()
    up = UP.read_text(encoding="utf-8")
    down = DOWN.read_text(encoding="utf-8")
    sql(up)
    sql(down)
    assert state() == before
    sql(up)
    assert state() == before
    assert sql("""SELECT string_agg(rolname,',') FROM pg_roles
    WHERE rolname IN ('service_role','authenticated','anon') AND has_function_privilege(rolname,
    'public.work_commit(uuid,bigint,jsonb,jsonb,jsonb,timestamptz)','EXECUTE')""") == "service_role"
    print("PASS legacy server and held runs, ACL, migration, rollback, reapply", before, flush=True)
    for _ in range(2):
        plan = json.loads(sql("""EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
        SELECT 1 FROM public.work_agent_devices WHERE user_id=(SELECT id FROM auth.users LIMIT 1)
          AND device_id=(SELECT device_id FROM public.work_agent_devices LIMIT 1)
          AND generation=1 AND status='active' FOR SHARE;"""))[0]
        nodes = [node for node in plan["Plan"]["Plans"] if "Parent Relationship" in node and node["Parent Relationship"] == "Outer"]
        print("PLAN", [(n["Node Type"], n["Plan Rows"], n["Actual Rows"]) for n in nodes],
              plan["Execution Time"], "ms", flush=True)
    first = queued()
    attempt = str(uuid.uuid4())
    claim = dict(first, status="claimed", attempt=1, revision=2, lease_id=attempt, lease_until=now(60))
    reject([run(dict(held, status="claimed", attempt=1, revision=2, lease_id=attempt, lease_until=now(60)))])
    reject([run(claim)])
    reject([run(first)], revoke=True)
    for patch in (dict(deviceId=str(uuid.uuid4())), dict(deviceGeneration=2), dict(deadlineAt=now(-1)),
                  dict(billingMode="api"), dict(bytes=48001), dict(accountGeneration=0), dict(billingRevision=0),
                  dict(approvalHash=None), dict(channel="telegram"), dict(executor="kanana"), dict(resultMode="reply_only")):
        reject([run(dict(first, scope=dict(first["scope"], **patch)))])
    assert commit(1, [run(first)])["ok"]
    sql(down, expected="DEVICE_REQUESTS_PENDING")
    assert sql("SELECT queued_count FROM public.work_agent_limits") == "3"
    reject([run(queued()) for _ in range(3)])
    reject([run(claim)])
    reject(event(claim, attempt, 1, "claim"), revoke=True)
    with ThreadPoolExecutor(2) as pool:
        responses = list(pool.map(lambda _: commit(2, event(claim, attempt, 1, "claim")), range(2)))
    assert sum(row["ok"] for row in responses) == 1
    assert sql("SELECT active_run_id FROM public.work_agent_limits") == first["run_id"]
    reject([run(dict(server, status="claimed", lease_id=str(uuid.uuid4()), attempt=1, revision=2))])
    start = dict(claim, status="running", revision=3, started_at=now(), lease_until=now(60))
    reject(event(start, attempt, 2, "start"), revoke=True)
    reject(event(start, str(uuid.uuid4()), 2, "start"))
    reject(event(start, attempt, 3, "start"))
    reject(event(dict(start, scope=dict(first["scope"], approvalHash="d"*64)), attempt, 2, "start"))
    cancelled = dict(claim, status="cancelled", revision=3, lease_id=None, lease_until=None, finished_at=now())
    test_transition(event(cancelled, attempt, 2, "start"))
    assert commit(3, event(start, attempt, 2, "start"))["ok"]
    reject(event(start, attempt, 2, "start"))
    renew = dict(start, revision=4, lease_until=now(60))
    reject(event(renew, attempt, 3, "start"))
    stopped = dict(renew, lease_id=None, lease_until=None, finished_at=now())
    test_transition(event(dict(stopped, status="discarded"), attempt, 3, "renew"))
    test_transition(event(dict(stopped, status="unknown"), attempt, 3, "renew"))
    test_transition(event(dict(stopped, status="unknown"), attempt, 3, "unknown"))
    assert commit(4, event(renew, attempt, 3, "renew"))["ok"]
    done = dict(renew, revision=5, status="succeeded", finished_at=now(), lease_id=None, lease_until=None)
    reject(event(done, attempt, 4, "result"), revoke=True)
    reject(event(done, attempt, 4, "result", body=False))
    mismatch = event(done, attempt, 4, "result")
    mismatch[-1]["row"]["body"] = "different"
    reject(mismatch)
    unknown = dict(done, status="unknown")
    assert commit(5, [run(unknown)])["ok"]
    assert sql("SELECT active_run_id IS NULL FROM public.work_agent_limits") == "t"
    reject(event(dict(start, revision=6), attempt, 4, "start"))
    other = dict(server, status="claimed", revision=2, lease_id=str(uuid.uuid4()), attempt=1)
    assert commit(6, [run(other)])["ok"]
    valid = dict(done, revision=6)
    reject(event(valid, str(uuid.uuid4()), 4, "result"))
    reject(event(valid, attempt, 4, "result"), revoke=True)
    assert commit(7, event(valid, attempt, 4, "result"))["ok"]
    assert sql("SELECT active_run_id FROM public.work_agent_limits") == server["run_id"]
    reject(event(valid, attempt, 4, "result"))
    reject([run(dict(first, revision=7))])
    assert state() == [8, 1, 1, 0, 3, 1, 1, 0]
    print("PASS competing claims, per-run lease, revocation, unknown recovery, stale events", state(), flush=True)
    attach = "\\set run "+first["run_id"]+"\n\\set revision 8\n"+ATTACH
    with ThreadPoolExecutor(2) as pool:
        attached = list(pool.map(lambda _: json.loads(sql(attach)), range(2)))
    assert sum(row["ok"] for row in attached) == 1, [r.get("code") for r in attached]
    assert not json.loads(sql(attach.replace("revision 8", "revision 9")))["ok"]
    assert state() == [9, 2, 2, 0, 3, 1, 2, 0]
    assert commit(9, [run(dict(other, status="cancelled", revision=3, finished_at=now(), lease_id=None)),
                      run(dict(held, status="cancelled", revision=2))])["ok"]
    second = queued("claude_cli")
    assert commit(10, [run(second)])["ok"]
    next_id = str(uuid.uuid4())
    next_claim = dict(second, status="claimed", revision=2, attempt=1, lease_id=next_id, lease_until=now(60))
    assert commit(11, event(next_claim, next_id, 1, "claim"))["ok"]
    next_start = dict(next_claim, status="running", revision=3, started_at=now())
    assert commit(12, event(next_start, next_id, 2, "start"))["ok"]
    cancellation = dict(next_start, cancel_requested_at=now(), revision=4)
    assert commit(13, [run(cancellation)])["ok"]
    stopped = dict(cancellation, revision=5, lease_id=None, lease_until=None, finished_at=now())
    reject(event(dict(stopped, status="succeeded"), next_id, 3, "result"))
    test_transition(event(dict(stopped, status="discarded"), next_id, 3, "result", body=False))
    assert commit(14, [run(dict(stopped, status="discarded"))])["ok"]
    assert sql("SELECT queued_count=0 AND active_run_id IS NULL FROM public.work_agent_limits") == "t"
    after = state()
    assert after == [15, 2, 2, 0, 4, 1, 3, 0]
    sql(down)
    assert state() == after
    reject([run(queued())])
    sql(up)
    assert state() == after
    print("PASS single attached card, cancellation, rollback retains output and receipt", after)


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
        sys.dont_write_bytecode = True
        fixture = module("preflight", FOLDER / "work-agent-preflight/verify_postgres.py")
        local = module("local", FOLDER / "confirmed-card/verify_local_card.py")
        fixture.exercise = lambda execute: exercise(execute, fixture, local)
        fixture.run(args.pg_bin.resolve())
