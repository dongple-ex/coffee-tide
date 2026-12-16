import argparse
import base64
import hashlib
import hmac
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time

DRY_RUN = True
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, HERE.parent / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def jwt(key, role, owner):
    def encode(payload):
        return base64.urlsafe_b64encode(payload).rstrip(b"=")
    claims = {"role": role, "sub": owner, "exp": int(time.time()) + 900}
    body = encode(json.dumps({"alg": "HS256", "typ": "JWT"}).encode()) + b"." + encode(json.dumps(claims).encode())
    return (body + b"." + encode(hmac.digest(key.encode(), body, hashlib.sha256))).decode()


def exercise(execute, pg, binary, mode):
    def sql(statement):
        return execute("SET statement_timeout='30s';\n" + statement)

    assert sql("SELECT current_user='fixture' AND inet_server_addr()='127.0.0.1'::inet") == "t"
    assert sql("SELECT count(*) FROM pg_tables WHERE schemaname IN ('public','auth')") == "0"
    assert sql("SELECT count(*) FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role','ct_fixture_rest')") == "0"
    port = int(sql("SHOW port"))
    sql("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; "
        "CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);")
    password = sql(r"""
SELECT gen_random_uuid()::text || gen_random_uuid()::text AS pass \gset
SELECT format('CREATE ROLE ct_fixture_rest LOGIN NOINHERIT PASSWORD %L', :'pass') \gexec
GRANT anon, authenticated, service_role TO ct_fixture_rest;
SELECT :'pass';
""")
    assert len(password) == 72
    schema = (pg.BASE / "schema.sql").read_text(encoding="utf-8")
    for table in ("unified_items", "item_relations"):
        sql(re.search(r"CREATE TABLE IF NOT EXISTS public\." + table + r" \(.*?\n\);", schema, re.S).group())
    for name in ["20261021_telegram_channel.sql", *pg.OLD, pg.CHANGE]:
        sql((pg.BASE / "migrations" / name).read_text(encoding="utf-8"))
    assert sql("SELECT count(*) FROM public.unified_items") == "0"
    sql(load("channel", "tauri-1b/verify_channel.py").SEED)
    assert sql("SELECT count(*) FROM public.unified_items") == "3"
    assert sql("SELECT count(*) FROM public.unified_items WHERE id='source'") == "1"
    sql(r"""UPDATE public.unified_items SET privacy_scope='external_allowed',
        content=E'- [ ] server_private\n- [ ] next\n- [x] complete' WHERE id='source';""")
    assert sql("SELECT count(*) FROM public.telegram_links") == "0"
    sql("""INSERT INTO public.telegram_links(user_id,telegram_user_id,chat_id,display_name)
           SELECT id,'101','101','synthetic' FROM auth.users;""")
    def link():
        return sql("SELECT count(*)::text||':'||md5(jsonb_agg(to_jsonb(t) ORDER BY id)::text) FROM public.telegram_links t")
    before = link()
    assert before.startswith("1:")
    for name in ["20261219_work_local_card.sql", "20261220_work_devices.sql", "20261221_work_device_runs.sql"]:
        sql((pg.BASE / "migrations" / name).read_text(encoding="utf-8"))
    assert sql("SELECT count(*) FROM telegram_events") == "0"
    assert sql("SELECT count(*) FROM telegram_update_receipts") == "0"
    assert sql("SELECT to_regprocedure('public.work_channel(text,jsonb)') IS NULL") == "t"
    if mode == "missing":
        assert sql("""BEGIN; SET LOCAL ROLE service_role;
            SELECT public.telegram_claim_event(20,'101','101','/pc 납품 남은 일')->>'state';
            ROLLBACK;""") == "claimed"
        assert sql("SELECT count(*) FROM telegram_events") == "0"
        print("PASS legacy RPC classified a PC command as a general event, transaction rolled back")
    else:
        sql((pg.BASE / "migrations/20261222_work_channel.sql").read_text(encoding="utf-8"))
        assert sql("SELECT count(*) FROM public.work_channel_requests") == "0"
    assert link() == before
    owner = sql("SELECT id FROM auth.users ORDER BY id LIMIT 1")
    key = secrets.token_hex(32)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        rest_port = sock.getsockname()[1]
    rest_env = dict(PATH=os.defpath, HOME=os.environ["HOME"], LANG="C.UTF-8", PGPASSWORD=password,
                    PGRST_DB_URI=f"postgresql://ct_fixture_rest@127.0.0.1:{port}/postgres",
                    PGRST_SERVER_HOST="127.0.0.1", PGRST_SERVER_PORT=str(rest_port),
                    PGRST_DB_SCHEMAS="public", PGRST_DB_ANON_ROLE="anon", PGRST_DB_POOL="4",
                    PGRST_JWT_SECRET=key, PGRST_LOG_LEVEL="crit")
    with subprocess.Popen([binary], env=rest_env, stdin=subprocess.DEVNULL,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as server:
        try:
            for _ in range(100):
                if server.poll() is not None:
                    raise RuntimeError("PostgREST exited before becoming ready")
                with socket.socket() as sock:
                    sock.settimeout(0.1)
                    if sock.connect_ex(("127.0.0.1", rest_port)) == 0:
                        break
                time.sleep(0.05)
            else:
                raise TimeoutError("PostgREST loopback startup")
            with tempfile.TemporaryDirectory(dir=HERE, prefix=".ct31-") as directory:
                env = dict(PATH=os.defpath, HOME=directory, TMPDIR=directory, NODE_ENV="production",
                           LANG="C.UTF-8", NEXT_TELEMETRY_DISABLED="1", CT31_MODE=mode,
                           NEXT_PUBLIC_SUPABASE_URL=f"http://127.0.0.1:{rest_port}",
                           NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=jwt(key, "anon", owner),
                           SUPABASE_SECRET_KEY=jwt(key, "service_role", owner),
                           CT31_LOGIN=jwt(key, "authenticated", owner), CT31_OWNER=owner)
                with subprocess.Popen([shutil.which("node"), HERE / "roundtrip.cjs"], cwd=ROOT,
                                      stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                      text=True, env=env) as worker:
                    for line in worker.stdout:
                        if re.fullmatch(r"CT31 [A-Za-z0-9 _=.,-]{1,400}\n?", line):
                            print(line.strip(), flush=True)
                    if worker.wait() != 0:
                        raise RuntimeError("Local integration assertions failed")
        finally:
            if server.poll() is None:
                server.terminate()
                server.wait(timeout=10)
    assert link() == before
    assert sql("SELECT count(*) FROM telegram_events") == "0"
    assert sql("SELECT count(*) FROM work_agent_runs") == "0"
    if mode == "missing":
        assert sql("SELECT count(*) FROM telegram_update_receipts") == "0"
        print("PASS missing channel function, no receipts, no events, no work runs, original link unchanged")
        return
    assert sql("SELECT count(*) FROM telegram_update_receipts") == "9"
    assert sql("SELECT count(*) FROM work_channel_requests WHERE update_id=10") == "1"
    assert sql("SELECT count(*) FROM work_channel_requests WHERE state='cancelled'") == "2"
    assert sql("SELECT count(*) FROM work_channel_deliveries WHERE state='sent'") == "6"
    assert sql("SELECT count(*) FROM work_channel_requests WHERE state='waiting'") == "0"
    assert sql("SELECT count(*) FROM work_channel_requests WHERE executor<>'rules'") == "0"
    assert sql("SELECT count(*) FROM work_channel_deliveries WHERE state='delivery_unknown' AND tries=1") == "1"
    assert sql("SELECT count(*) FROM work_channel_deliveries WHERE state='sent' AND tries=2") == "1"
    assert sql("SELECT count(*) FROM work_channel_deliveries WHERE state IN ('ready','sending') OR local_count IS NOT NULL OR local_modified IS NOT NULL") == "0"
    assert sql("SELECT count(*) FROM work_agent_devices WHERE status='revoked'") == "1"
    print("PASS PostgREST, receipts, discarded aggregates, revoked synthetic PC, no work runs or general history")
    print("PASS nine receipts, one original query, two cancellations")
    print("delivery counts", sql("SELECT state, count(*) FROM work_channel_deliveries GROUP BY state ORDER BY state LIMIT 10"))
    sql((pg.BASE / "rollback" / "20261222_work_channel.sql").read_text(encoding="utf-8"))
    assert sql("SELECT to_regclass('public.work_channel_requests') IS NULL") == "t"
    assert link() == before
    print("PASS original synthetic link count 1 and hash unchanged through channel rollback")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--run", action="store_true")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--realtime", action="store_true")
    modes.add_argument("--before-channel", action="store_true")
    parser.add_argument("--pg-bin", type=Path)
    parser.add_argument("--postgrest", type=Path)
    args = parser.parse_args()
    DRY_RUN = not args.run
    if DRY_RUN:
        print("Dry run. Zero existing DB targets. Disposable PostgreSQL, PostgREST and Next.js on loopback only.")
        sys.exit(0)
    if not __debug__ or ROOT != Path.cwd() or not args.pg_bin or not args.postgrest or not (ROOT / ".next/BUILD_ID").is_file():
        parser.error("Use the project root, a clean local Next.js build, assertions, --pg-bin and --postgrest")
    if any(p.is_file() and p.name != ".env.example" for p in ROOT.glob(".env*")):
        parser.error("Use a clean worktree without local credentials")
    sys.dont_write_bytecode = True
    os.umask(0o077)
    pg = load("preflight", "work-agent-preflight/verify_postgres.py")
    mode = "missing" if args.before_channel else "timed" if args.realtime else "fast"
    pg.exercise = lambda sql: exercise(sql, pg, args.postgrest.resolve(), mode)
    pg.run(args.pg_bin.resolve())
