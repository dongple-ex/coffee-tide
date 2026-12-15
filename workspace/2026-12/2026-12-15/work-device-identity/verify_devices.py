import argparse
import importlib.util
import json
import secrets
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

DRY_RUN = True
PREFLIGHT = Path.cwd() / "workspace/2026-12/2026-12-15/work-agent-preflight/verify_postgres.py"
NAME = "20261220_work_devices.sql"


def exercise(execute, base):
    def sql(query, expected=None):
        return execute("SET statement_timeout='30s';\n" + query, expected)

    up = (base / "migrations" / NAME).read_text(encoding="utf8")
    down = (base / "rollback" / NAME).read_text(encoding="utf8")
    sql("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; "
        "CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);")
    assert sql("SELECT count(*) FROM auth.users") == "0"
    sql("INSERT INTO auth.users VALUES (gen_random_uuid());")
    assert sql("SELECT count(*) FROM auth.users") == "1"
    sql(up)
    assert sql("""SELECT string_agg(rolname,',' ORDER BY rolname) FROM pg_roles WHERE
        rolname IN ('anon','authenticated','service_role') AND has_function_privilege(rolname,
        'public.work_device_identity(text,uuid,uuid,integer,text,text,timestamptz)','EXECUTE')""") == "service_role"
    assert sql("""SELECT count(*) FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')
        AND (has_table_privilege(rolname,'public.work_agent_devices','UPDATE')
        OR has_table_privilege(rolname,'public.work_device_challenges','SELECT'))""") == "0"
    assert sql("SELECT count(*) FROM public.work_agent_devices") == "0"

    def command(action, ref, generation, digest, fresh=True):
        device, public = ref
        until = "clock_timestamp()+interval '60 seconds'" if fresh else "clock_timestamp()"
        return (rf"""\set device {device}
\set action {action}
\set gen {generation}
\set pub {public}
\set digest {digest}
SELECT id AS owner FROM auth.users \gset
SET ROLE service_role;
SELECT public.work_device_identity(:'action',:'owner',:'device',:gen,:'pub',:'digest',""" + until + ");")

    def pair():
        return str(uuid4()), "MCowBQYDK2VwAyEA" + secrets.token_urlsafe(32)

    def race(statement):
        with ThreadPoolExecutor(max_workers=2) as pool:
            assert sorted(pool.map(sql, [statement, statement])) == ["0", "1"]

    first, second, third = pair(), pair(), pair()
    digest = secrets.token_hex(32)
    assert sql(command("enroll", first, 0, digest)) == "1"
    assert sql(command("confirm", first, 1, secrets.token_hex(32))) == "0"
    race(command("confirm", first, 1, digest))
    sql(down, "REVOKE_WORK_DEVICES_FIRST")
    expired = secrets.token_hex(32)
    assert sql(command("challenge", first, 1, expired)) == "1"
    assert sql("SELECT count(*) FROM public.work_device_challenges WHERE purpose='challenge'") == "1"
    sql("UPDATE public.work_device_challenges SET expires_at=clock_timestamp() WHERE purpose='challenge'")
    assert sql(command("session", first, 1, expired)) == "0"
    assert sql("SELECT count(*) FROM public.work_device_challenges WHERE purpose='challenge'") == "0"
    assert sql(command("challenge", first, 1, digest)) == "1"
    race(command("session", first, 1, digest))
    assert sql(command("nonce", first, 1, digest, False)) == "0"
    race(command("nonce", first, 1, digest))
    assert sql("SELECT count(*) FROM public.work_device_challenges") == "1"
    assert sql(command("enroll", second, 0, digest)) == "2"
    assert sql(command("enroll", third, 0, digest)) == "3"
    assert sql(command("confirm", second, 2, digest)) == "0"
    assert sql(command("confirm", third, 3, digest)) == "3"
    assert sql(command("nonce", first, 1, secrets.token_hex(32))) == "0"
    assert sql("SELECT count(*) FROM public.work_device_challenges") == "0"
    assert sql("SELECT count(*) FROM public.work_agent_devices WHERE status='active'") == "1"
    assert sql("SELECT count(*) FROM public.work_agent_devices WHERE enrollment_hash IS NOT NULL") == "0"
    print("PASS single-use confirmation, challenge and nonce, replacement, old key and expiry checks")
    for i in range(2):
        plan = json.loads(sql(r"""SELECT id AS owner FROM auth.users \gset
EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT device_id,generation,public_key FROM public.work_agent_devices
WHERE user_id=:'owner' AND status='active' LIMIT 1;"""))[0]
        node = plan["Plan"]["Plans"][0]
        print("Lookup", i + 1, node["Node Type"], "planned", node["Plan Rows"], "actual", node["Actual Rows"],
              "time", plan["Execution Time"], "ms")
    assert sql(command("revoke", third, 1, digest)) == "0"
    assert sql(command("revoke", third, 3, digest)) == "3"
    assert sql(command("challenge", third, 3, digest)) == "0"
    assert sql("SELECT count(*) FROM public.work_agent_devices WHERE status='active'") == "0"
    fourth = pair()
    assert sql(command("enroll", fourth, 0, digest)) == "4"
    assert sql("SELECT count(*) FROM public.work_agent_devices WHERE status='pending'") == "1"
    sql("UPDATE public.work_agent_devices SET expires_at=clock_timestamp() WHERE status='pending'")
    assert sql(command("confirm", fourth, 4, digest)) == "0"
    assert sql("SELECT count(*) FROM public.work_agent_devices WHERE status='active'") == "0"
    sql(down)
    assert sql("SELECT to_regclass('public.work_agent_devices') IS NULL") == "t"
    sql(up)
    assert sql("SELECT count(*) FROM public.work_agent_devices") == "0"
    print("PASS ACL, revoke, guarded rollback and reapply")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--run", action="store_true")
    parser.add_argument("--pg-bin", type=Path)
    parser.add_argument("--base", type=Path, default=Path.cwd() / "supabase")
    args = parser.parse_args()
    DRY_RUN = not args.run
    if DRY_RUN:
        print("Dry run. Zero existing database targets. --run --pg-bin DIR starts an isolated fixture.")
    else:
        if not __debug__ or not args.pg_bin or not args.pg_bin.is_dir() or not PREFLIGHT.is_file():
            parser.error("Enable assertions, run from project root and supply --pg-bin DIR")
        sys.dont_write_bytecode = True
        spec = importlib.util.spec_from_file_location("preflight", PREFLIGHT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.exercise = lambda sql: exercise(sql, args.base)
        module.run(args.pg_bin.resolve())
