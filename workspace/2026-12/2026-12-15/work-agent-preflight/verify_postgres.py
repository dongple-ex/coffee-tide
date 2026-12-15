import argparse
import concurrent.futures
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import tempfile
import uuid

DRY_RUN = True
BASE = Path(__file__).resolve().parents[4] / "supabase"
CHANGE = "20261218_work_execution_target.sql"
OLD = ["20261214_work_agents.sql", "20261215_work_documents.sql",
       "20261216_work_memory.sql", "20261217_work_watches.sql"]


def run(bin_path):
    with tempfile.TemporaryDirectory(prefix="ct31-") as temp:
        base = Path(temp)
        data = base / "data"
        env = {k: v for k,v in os.environ.items() if not k.upper().startswith("PG")}

        def invoke(program, *args, stdin="", expected=None):
            if program == "pg_ctl":
                with (base / "control.log").open("ab") as log:
                    subprocess.run([str(bin_path / program), *map(str,args)], stdin=subprocess.DEVNULL,
                                   stdout=log, stderr=log, timeout=75, check=True,
                                   env=env, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                return
            result = subprocess.run([str(bin_path / program), *map(str,args)],input=stdin,encoding="utf-8",errors="replace",
                                    capture_output=True,env=env,timeout=60,check=False,
                                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if expected:
                if not result.returncode or expected not in result.stderr:
                    raise RuntimeError("missing expected rejection " + expected)
            elif result.returncode:
                raise RuntimeError(program + ": " + result.stderr[-1500:])
            return result.stdout.strip()

        with socket.socket() as sock:
            sock.bind(("127.0.0.1",0))
            port = str(sock.getsockname()[1])
        pw = base / "pw"
        password = secrets.token_urlsafe(36)
        pw.write_text(password,encoding="ascii")
        try:
            invoke("initdb","-D",data,"--locale=C","--encoding=UTF8","-U","fixture","-A","scram-sha-256","--pwfile",pw)
        finally:
            pw.unlink()
        env.update(PGHOST="127.0.0.1",PGPORT=port,PGDATABASE="postgres",PGUSER="fixture",PGCLIENTENCODING="UTF8")
        try:
            invoke("pg_ctl","-D",data,"-o","-h 127.0.0.1 -p "+port,"-l",base/"postgres.log","-w","start")
            env["PGPASSWORD"] = password
            def sql(text,expected=None):
                return invoke("psql","-X","-qAt","-v","ON_ERROR_STOP=1",stdin=text,expected=expected)
            assert Path(sql("SHOW data_directory")).resolve()==data.resolve()
            exercise(sql)
        finally:
            if (data / "postmaster.pid").exists():
                invoke("pg_ctl","-D",data,"-m","fast","-w","stop")


def exercise(sql):
    schema = (BASE / "schema.sql").read_text(encoding="utf-8")
    sql("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; "
        "CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);")
    for table in ("unified_items", "item_relations"):
        stmt = re.search(r"CREATE TABLE IF NOT EXISTS public\." + table + r" \(.*?\n\);", schema, re.S)
        if not stmt:
            raise ValueError(table)
        sql(stmt.group())
    for path in OLD:
        sql((BASE / "migrations" / path).read_text(encoding="utf-8"))
    owner, other, device = map(str, (uuid.uuid4(),uuid.uuid4(),uuid.uuid4()))
    assert sql("SELECT count(*) FROM work_agent_runs") == "0"
    sql(f"""
    INSERT INTO auth.users VALUES ('{owner}'),('{other}');
    INSERT INTO unified_items (user_id,id,source,title,item_type,attributes) VALUES
      ('{owner}','task','manual','T','task','{{}}'),('{owner}','board','manual','B','note','{{"workCanvas":{{"taskId":"task"}}}}'),
      ('{owner}','source','manual','S','document','{{}}');
    INSERT INTO work_agents(user_id,agent_id,name,role,executor,status,revision)
      VALUES ('{owner}','agent','W','writer','kanana','active',1);
    INSERT INTO work_agent_bindings(user_id,task_id,agent_id,board_item_id,status,permissions,revision)
      VALUES ('{owner}','task','agent','board','active','["create_document"]',1);
    INSERT INTO work_agent_memories(user_id,memory_id,task_id,agent_id,revision,kind,state,content,expires_at)
      VALUES ('{owner}','memo','task','agent',1,'decision','candidate','fixture',now()+interval '1 hour');
    INSERT INTO work_agent_watches(user_id,rule_id,task_id,board_item_id,agent_id,source_id,type,selector,action,
      status,revision,binding_revision,agent_revision,last_source_version,last_fingerprint,last_attempt_at,last_success_at,gap)
      VALUES ('{owner}','rule','task','board','agent','source','source_revision','["content"]','notify','active',
      1,1,1,2,repeat('a',64),now(),now(),false);
    INSERT INTO work_agent_decisions(user_id,event_key,rule_id,rule_revision,board_item_id,agent_id,source_id,source_version,
      decision,reason,policy_version,observed_at)
      VALUES ('{owner}',repeat('b',64),'rule',1,'board','agent','source',2,'notified','CHANGED',1,now());
    INSERT INTO work_alerts(user_id,alert_id,event_key,task_id,state,revision,from_version,to_version,affected_memory_ids,gap)
      VALUES ('{owner}',gen_random_uuid(),repeat('b',64),'task','unread',1,1,2,'[]',false);
    """)

    def row(key, target=None, status="queued"):
        scope = {"operation": "create_document", "taskId": "task"}
        if target is not None:
            scope.update(executionTarget=target, deviceId=device, deviceGeneration=1, holdReason="needs_user_confirmation")
        return dict(run_id=key, request_id="r-"+key, task_id="task", agent_id="agent", board_item_id="board",
                    thread_id="thread", operation="create_document", fingerprint="b"*64, scope=scope, status=status,
                    revision=1, attempt=0, available_at="2026-12-15T00:00:00Z")

    def commit(rev, *items, user=owner):
        changes = json.dumps([{"op": "put", "table": "work_agent_runs", "row": v} for v in items])
        return json.loads(sql(f"SELECT public.work_commit('{user}',{rev},'[]','{changes}',NULL)"))

    assert commit(0,row("historic",status="succeeded"),row("server"))["ok"]
    sql(f"""INSERT INTO work_agent_outputs(user_id,run_id,revision,kind,expires_at,provider,body,evidence,state)
      VALUES ('{owner}','historic',1,'document',now()+interval '1 hour','kanana','fixture','[]','attached')""")

    def snapshot():
        return [sql(f"SELECT count(*)::text || '/' || md5(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text)::text) FROM {t} t")
                for t in ["unified_items", "work_agent_outputs", "work_agent_memories", "work_alerts", "work_agent_bindings"]]

    before = snapshot()
    print("legacy counts", [v.split('/')[0] for v in before], flush=True)
    baseline = json.dumps([{"op": "put", "table": "work_agent_runs", "row": row("pc","device","claimed")}])
    assert sql(f"BEGIN; SELECT public.work_commit('{owner}',1,'[]','{baseline}',NULL)->>'ok'; ROLLBACK;") == "true"
    assert sql("SELECT count(*) FROM work_agent_runs") == "2"
    print("PR3 baseline accepted unapproved claim in rolled-back fixture",flush=True)
    up = (BASE / "migrations" / CHANGE).read_text(encoding="utf-8")
    down = (BASE / "rollback" / CHANGE).read_text(encoding="utf-8")
    sql(up)
    assert sql("SELECT count(*) FROM work_agent_runs WHERE execution_target='server'") == "2"
    sql(down)
    assert snapshot() == before
    sql(up)
    assert snapshot() == before
    print("migration, rollback, reapply OK",flush=True)
    waiting = row("pc","device")
    assert commit(1,waiting)["ok"]
    assert sql("SELECT queued_count FROM work_agent_limits") == "2"
    assert sql("SELECT run_id FROM work_agent_runs WHERE status='queued' AND "
               "(scope->'executionTarget' IS NULL OR scope->>'executionTarget'='server')") == "server"
    assert not commit(0,row("foreign","device"),user=other)["ok"]
    assert not commit(2,row("invalid","cloud"))["ok"]
    assert not commit(2,row("pc"))["ok"]
    replay = row("pc","device")
    replay["scope"]["deviceGeneration"] = 2
    assert not commit(2,replay)["ok"]
    assert not commit(2,row("bad","device","succeeded"))["ok"]
    sql(down, expected="DEVICE_REQUESTS_PENDING")
    claim = dict(row("server",status="claimed"), lease_id="local", attempt=1, revision=2)
    invalid = dict(waiting,status="claimed", lease_id="local-pc", attempt=1, revision=2)
    with concurrent.futures.ThreadPoolExecutor(5) as pool:
        tasks = [pool.submit(commit,2,v) for v in (invalid,claim,claim,invalid)]
        refs = pool.submit(sql,"SELECT count(*) FROM work_agent_runs")
        result = [t.result()["ok"] for t in tasks]
        assert refs.result() == "3"
    assert result[0] is False and result[3] is False and sum(result)==1,result
    assert sql("SELECT active_run_id FROM work_agent_limits") == "server"
    assert sql("SELECT status FROM work_agent_runs WHERE run_id='pc'") == "queued"
    assert not commit(3,invalid)["ok"]
    assert not commit(3,row("other",status="running"))["ok"]
    assert not commit(3,*[row("overflow"+str(i)) for i in range(5)])["ok"]
    assert commit(3,dict(waiting,status="cancelled",revision=2))["ok"]
    assert commit(4,dict(claim,status="unknown",revision=3,lease_id=None))["ok"]
    def commit_receipt(sequence, receipt_hash):
        event = dict(operation="device_preflight", request_id="pc/event/"+str(sequence),
                     fingerprint=receipt_hash, target_id="pc", revision=sequence,
                     receipt=dict(taskId="task", resultMode="reply_only", seq=sequence, phase="sent"))
        changes = json.dumps([{"op": "put", "table": "work_request_receipts", "row": event}])
        return json.loads(sql(f"SELECT public.work_commit('{owner}',5,'[]','{changes}',NULL)"))

    with concurrent.futures.ThreadPoolExecutor(2) as pool:
        committed = list(pool.map(lambda _: commit_receipt(1, "b"*64)["ok"], range(2)))
    assert sum(committed)==1
    assert sql("SELECT revision FROM work_agent_limits") == "6"
    assert sql("SELECT count(*) FROM work_request_receipts WHERE operation='device_preflight' "
               "AND receipt->>'resultMode'='reply_only' AND NOT receipt ? 'body'") == "1"
    assert sql("SELECT count(*) FROM work_agent_outputs WHERE run_id='pc'") == "0"
    assert sql("SELECT count(*) FROM work_agent_runs WHERE run_id='pc' AND prompt IS NOT NULL") == "0"
    assert not commit(6,waiting)["ok"]
    print("PASS duplicate delivery receipt race, no body/card, cancelled device cannot be requeued",flush=True)
    sql(down)
    sql(up)
    assert snapshot()==before
    assert sql("SELECT count(*) FROM work_agent_runs WHERE execution_target='device' AND status='cancelled'")=="1"
    assert sql("SELECT count(*) FROM work_agent_limits WHERE queued_count=0 AND active_run_id IS NULL")=="1"
    print("PASS concurrent claims, ownership, stale generations, completion guard, limits and legacy rows",flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--pg-bin",required=True,type=Path)
    parser.add_argument("--run",action="store_true")
    args = parser.parse_args()
    DRY_RUN = not args.run
    if not DRY_RUN:
        if not __debug__:
            raise SystemExit("Assertions must be enabled")
        run(args.pg_bin.resolve())
    else:
        print("Read-only preview, zero existing DB targets. --run creates one disposable local cluster.")
