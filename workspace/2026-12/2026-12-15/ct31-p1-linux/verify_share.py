import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import sys
import uuid

from verify_roundtrip import load, ROOT

DRY_RUN = True


def exercise(execute, pg):
    local = load("local_card", "confirmed-card/verify_local_card.py")
    runs = load("device_runs", "device-runs/verify_device_runs.py")
    runs.exercise(execute, pg, local)

    def sql(statement):
        return execute("SET statement_timeout='30s';\n" + statement)

    def snapshot():
        return sql("""SELECT jsonb_build_array(
          (SELECT md5(jsonb_agg(to_jsonb(i) ORDER BY i.id)::text) FROM unified_items i),
          (SELECT md5(jsonb_agg(to_jsonb(o) ORDER BY o.run_id)::text) FROM work_agent_outputs o),
          (SELECT md5(jsonb_agg(to_jsonb(r) ORDER BY r.run_id)::text) FROM work_agent_runs r),
          (SELECT md5(jsonb_agg(to_jsonb(l) ORDER BY l.id)::text) FROM telegram_links l))""")

    sql((pg.BASE / "migrations/20261021_telegram_channel.sql").read_text(encoding="utf-8"))
    assert sql("SELECT count(*) FROM telegram_links") == "0"
    sql("""INSERT INTO public.telegram_links(user_id,telegram_user_id,chat_id,display_name)
           SELECT id,'101','101','synthetic' FROM auth.users""")
    assert sql("SELECT count(*) FROM telegram_links") == "1"
    assert sql("SELECT count(*) FROM work_agent_outputs WHERE state='attached'") == "1"
    assert sql("SELECT count(*) FROM work_agent_devices WHERE status='active'") == "1"
    before = snapshot()
    sql((pg.BASE / "migrations/20261222_work_channel.sql").read_text(encoding="utf-8"))
    assert sql("SELECT count(*) FROM work_channel_deliveries") == "0"
    assert sql("""SELECT count(*) FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')
      AND has_function_privilege(rolname,'public.work_channel(text,jsonb)','EXECUTE')""") == "1"
    assert sql("SELECT has_function_privilege('service_role','public.work_channel(text,jsonb)','EXECUTE')") == "t"
    owner = sql("SELECT id FROM auth.users ORDER BY id LIMIT 1")
    device = sql("SELECT device_id FROM work_agent_devices WHERE status='active' ORDER BY device_id LIMIT 1")

    def rpc(op, **data):
        packet = json.dumps([op, dict(user=owner, enabledUsers=[owner], monthlyLimit=200, **data)]).encode().hex()
        return json.loads(sql(r"""SET ROLE service_role;
            WITH args AS (SELECT convert_from(decode($1, 'hex'), 'UTF8')::jsonb AS payload)
            SELECT public.work_channel(payload->>0, payload->1) FROM args
            \bind """ + packet + "\n\\g"))

    def parallel(op, **values):
        with ThreadPoolExecutor(4) as workers:
            return list(workers.map(lambda _: rpc(op, **values), range(4)))

    fields = dict(mode="pc", taskId="task", alias="납품", local=False, server=False, sharing=True)
    active = rpc("save", revision=0, **fields)
    assert active["revision"] == 1 and active["mode"] == "pc"
    share = active["share"]
    assert set(share) == {"preview", "runId", "shareId"}
    assert re.fullmatch(r"납품 · 저장한 초안 1건 · \d{4}-\d\d-\d\d \d\d:\d\d · 본문과 링크 제외", share["preview"])
    assert "A1" not in share["preview"]
    ref = dict(deviceId=device, generation=1, revision=1)
    request = dict(**ref, runId=share["runId"], shareId=share["shareId"])
    for field, value in (("deviceId", str(uuid.uuid4())), ("generation", 2), ("revision", 2),
                         ("runId", str(uuid.uuid4())), ("shareId", str(uuid.uuid4()))):
        assert rpc("share", **{**request, field: value})["state"] == "cancelled"
    assert sql("SELECT count(*) FROM work_channel_deliveries") == "0"
    accepted = parallel("share", **request)
    assert {row["id"] for row in accepted} == {share["shareId"]}
    assert sql("SELECT count(*) FROM work_channel_deliveries WHERE kind='share'") == "1"
    claims = parallel("claim", id=share["shareId"])
    winners = [row for row in claims if row.get("acquired")]
    assert len(winners) == 1 and winners[0]["preview"] == share["preview"] and winners[0]["chat"] == "101"
    assert rpc("finish", id=share["shareId"], state="delivery_unknown")["ok"]
    assert rpc("share", **request)["id"] == share["shareId"]
    assert rpc("claim", id=share["shareId"])["state"] == "delivery_unknown"
    assert rpc("pull", **ref)["ready"] == []
    assert sql("SELECT count(*) FROM work_channel_deliveries WHERE tries=1 AND state='delivery_unknown'") == "1"
    assert sql("SELECT count(*) FROM work_channel_requests") == "0"
    print("PASS four identical shares, one delivery, one claim, no body, no retry on unknown")
    second = rpc("save", revision=1, **fields)
    assert second["share"]["shareId"] != share["shareId"]
    changed = dict(request, revision=2, shareId=second["share"]["shareId"])
    assert rpc("share", **changed)["state"] == "ready"
    assert rpc("save", revision=2, **{**fields, "mode": "paused", "sharing": False})["mode"] == "paused"
    assert rpc("claim", id=changed["shareId"])["state"] == "cancelled"
    assert sql("SELECT count(*) FROM work_channel_deliveries WHERE state='cancelled' AND tries=0") == "1"
    assert snapshot() == before
    sql((pg.BASE / "rollback/20261222_work_channel.sql").read_text(encoding="utf-8"))
    assert snapshot() == before
    print("PASS paused before claim, original draft, board, run and Telegram link hashes unchanged")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--pg-bin", type=Path)
    parser.add_argument("--run", action="store_true")
    args = parser.parse_args()
    DRY_RUN = not args.run
    if DRY_RUN:
        print("Dry run. Zero existing DB targets. One disposable PostgreSQL cluster, synthetic data only.")
    else:
        if not __debug__ or ROOT != Path.cwd() or not args.pg_bin:
            parser.error("Run with assertions from the project root and specify --pg-bin")
        sys.dont_write_bytecode = True
        pg = load("preflight", "work-agent-preflight/verify_postgres.py")
        pg.exercise = lambda execute: exercise(execute, pg)
        pg.run(args.pg_bin.resolve())
