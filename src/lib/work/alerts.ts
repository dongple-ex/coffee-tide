import "server-only";
import { recoverableDenial } from "./access";
import { changeRequest } from "./changes";
import { DAY, ensure, exact, found, id, integer, pageQuery, revisionMatches, type Data } from "./protocol";
import type { Stored, WorkAlert } from "./records";
import { available, type WorkStore } from "./store";
import { watchAccess } from "./watches";

const lifetime = 30 * DAY;

async function alertSource(tx: WorkStore, alert: Stored<WorkAlert>) {
  const event = found(await tx.one("work_agent_decisions", { event_key: alert.event_key }));
  ensure(event.decision === "notified" && event.source_version === alert.to_version, 404, "NOT_FOUND", "알림의 원본을 확인해 주세요.");
  const rule = found(await tx.one("work_agent_watches", { rule_id: event.rule_id, task_id: alert.task_id }));
  ensure(rule.status !== "revoked" || event.source_id !== rule.source_id,
    403, "SOURCE_FORBIDDEN", "접근이 종료된 자료입니다.");
  const { source } = await watchAccess(tx, {
    task_id: alert.task_id, board_item_id: found(event.board_item_id), agent_id: found(event.agent_id), source_id: event.source_id,
  });
  const deadline = Math.min(Date.parse(alert.created_at), Date.parse(event.created_at)) + lifetime;
  ensure(deadline > Date.now(), 410, "ALERT_EXPIRED", "알림의 보관 기간이 지났습니다.");
  tx.before(deadline);
  return { event, source };
}

export async function listAlerts(tx: WorkStore, body: Data) {
  const task = id(body.taskId);
  const page = pageQuery(tx.owner, "alerts", exact(body, ["taskId", "state", "cursor", "limit"]));
  let query = tx.db.from("work_alerts").select("*").eq("user_id", tx.owner).eq("task_id", task)
    .gt("created_at", new Date(Date.now() - lifetime).toISOString());
  if (body.state !== undefined) {
    const state = id(body.state);
    ensure(["unread", "read", "dismissed"].includes(state));
    query = query.eq("state", state);
  }
  if (page.last) {
    const [at, key] = page.last.split("|");
    ensure(/^[0-9T:.+Z-]+$/.test(at) && /^[a-f0-9-]{36}$/.test(key), 400, "INVALID_CURSOR", "알림을 다시 불러와 주세요.");
    query = query.or("created_at.lt." + at + ",and(created_at.eq." + at + ",alert_id.lt." + key + ")");
  }
  const rows = available(await query.order("created_at", { ascending: false }).order("alert_id", { ascending: false })
    .limit(page.size + 1)) as Stored<WorkAlert>[];
  const items = [];
  for (const alert of rows.slice(0, page.size)) {
    try {
      const { event, source } = await alertSource(tx, alert);
      items.push({
        alertId: alert.alert_id, taskId: task, ruleId: event.rule_id, ruleRevision: event.rule_revision,
        sourceId: event.source_id, sourceTitle: source.title, state: alert.state, revision: alert.revision, reason: event.reason,
        fromVersion: alert.from_version, toVersion: alert.to_version, gap: alert.gap, affectedMemoryIds: alert.affected_memory_ids,
        createdAt: alert.created_at, readAt: alert.read_at, dismissedAt: alert.dismissed_at,
      });
    } catch (error) { recoverableDenial(error); }
  }
  const last = rows[page.size - 1];
  return { items, nextCursor: rows.length > page.size ? page.next(last.created_at + "|" + last.alert_id) : null };
}

export async function updateAlert(tx: WorkStore, alertId: string, body: Data) {
  exact(body, ["requestId", "expectedRevision", "state"]);
  const state = body.state;
  const expected = integer(body.expectedRevision);
  ensure(state === "read" || state === "dismissed", 422, "INVALID_TRANSITION", "읽음 또는 닫기를 선택해 주세요.");
  ensure(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(alertId), 404, "NOT_FOUND", "알림을 찾을 수 없습니다.");
  const prior = found(await tx.one("work_alerts", { alert_id: alertId }));
  await alertSource(tx, prior);
  const change = await changeRequest(tx, "alert", alertId, body);
  let row: WorkAlert = prior;
  if (prior.state !== "dismissed" && prior.state !== state && !change.prior) {
    revisionMatches(expected, prior.revision);
    const now = new Date().toISOString();
    row = { ...prior, state, revision: prior.revision + 1, ...(state === "read" ? { read_at: now } : { dismissed_at: now }) };
    tx.put("work_alerts", row);
  }
  const result = { alertId, state: row.state, revision: row.revision };
  if (!change.prior) { change.save(row.revision, { taskId: row.task_id, ...result }); }
  return result;
}
