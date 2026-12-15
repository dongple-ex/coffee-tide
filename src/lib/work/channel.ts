import "server-only";
import { telegramDb } from "../telegram/store";
import { sendChannelMessage, TelegramSendError } from "../telegram/sender";
import { telegramConfig } from "../telegram/config";
import { localDraftEnabled } from "./agents";
import { isDeviceId } from "./devicePlan";
import type { DeviceIdentity } from "./deviceIdentity";
import { ensure, exact, id, integer, sha, type Data } from "./protocol";

const aliasPattern = /^[가-힣A-Za-z0-9_-]{1,24}$/;
const queryPattern = /^(?:([가-힣A-Za-z0-9_-]{1,24}) +)??(남은 일|완료|완료 건수|최종 변경|최종 변경 시각|변경 시각)$/;

export function parseChannelMessage(text: string) {
  const explicit = /^\/pc/i.test(text);
  const body = text.replace(/^\/pc(?:@\w+)?(?:\s+|$)/i, "").trim();
  const matched = body.match(queryPattern);
  const kind = /^\/pcstatus$/i.test(text) ? "status" : /^\/pccancel$/i.test(text) ? "cancel" :
    !matched ? "help" : matched[2] === "남은 일" ? "open" : matched[2].startsWith("완료") ? "done" : "changed";
  return { plain: !explicit, kind, ...(matched?.[1] ? { alias: matched[1] } : {}) };
}

function settings() {
  const cap = Number(process.env.WORK_CHANNEL_MONTHLY_LIMIT);
  const enabledUsers = (process.env.WORK_CHANNEL_USERS ?? "").split(",").map(v => v.trim())
    .filter(value => isDeviceId(value) && localDraftEnabled(value));
  const monthlyLimit = Number.isSafeInteger(cap) && cap >= 8 && cap <= 1000000 && telegramConfig() ? cap : 0;
  return { enabledUsers, monthlyLimit };
}

async function rpc(op: string, input: Data) {
  const { data, error } = await telegramDb().rpc("work_channel", { p_op: op, p_data: { ...input, ...settings() } });
  ensure(!error && data && typeof data === "object", 503, "CHANNEL_UNAVAILABLE", "Telegram PC 연결 상태를 확인해 주세요.");
  return data as Data;
}

export async function channelSettings(owner: string, input: Data) {
  const action = input.action;
  ensure(action === "status" || action === "save");
  if (action === "status") {
    exact(input, ["action"]);
  } else {
    exact(input, ["action", "mode", "revision", "alias", "taskId", "server", "local", "sharing"]);
    integer(input.revision, 0);
    ensure(typeof input.server === "boolean" && typeof input.local === "boolean" && typeof input.sharing === "boolean");
    ensure(input.mode === "pc" || input.mode === "paused" || input.mode === "server");
    ensure(typeof input.alias === "string" && (aliasPattern.test(input.alias) || (input.mode !== "pc" && !input.alias)),
      422, "CHANNEL_ALIAS", "업무 별칭은 한글, 영문, 숫자, 밑줄, 하이픈으로 1~24자까지 입력하세요.");
    if (input.mode === "pc" || input.taskId !== "") { id(input.taskId); }
    ensure(input.mode !== "pc" || input.server || input.local || input.sharing, 422, "CHANNEL_SCOPE", "허용할 항목을 선택하세요.");
  }
  const value = await rpc(action, { ...input, user: owner });
  ensure(value.state !== "conflict", 409, "REVISION_CONFLICT", "설정이 변경되었습니다. 최신 설정과 비교해 주세요.");
  ensure(value.state !== "unlinked", 409, "NOT_LINKED", "Telegram 개인 채팅을 먼저 연결해 주세요.");
  ensure(value.state !== "denied", 403, "CHANNEL_DISABLED", "PC 등록, 허용 업무와 월 통신 한도를 확인해 주세요.");
  return value;
}

function timestamp(value: unknown) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) { return "확인 불가"; }
  return new Date(Date.parse(value) + 9 * 3600000).toISOString().slice(0, 16).replace("T", " ");
}

export function formatChannelReply(data: Data) {
  switch (data.kind) {
    case "instructions": return "CoffeeTide 설정에서 Telegram 개인 PC 모드를 먼저 켜 주세요.";
    case "paused": return "PC 수신이 중지됐습니다. CoffeeTide 설정에서 연결과 수신 권한을 확인해 주세요.";
    case "offline": return "PC 확인 불가 · 트레이 앱과 수신 설정을 확인해 주세요.";
    case "cancel": return "대기 중인 PC 조회를 취소했습니다. 전송이 시작된 회신은 취소되지 않습니다.";
    case "limit": return "PC 요청 한도에 도달했습니다. 대기 건수와 통신 한도를 확인해 주세요.";
    case "status": {
      const recent = typeof data.seen === "string" && Date.now() - Date.parse(data.seen) < 1800000;
      return "PC " + (recent ? "최근 수신 확인" : "확인 불가") + " · 마지막 응답 " + timestamp(data.seen) + " (한국 시각) · 원격 작성 꺼짐";
    }
    case "share": {
      ensure(typeof data.preview === "string" && data.preview.length <= 600);
      return data.preview;
    }
    case "open":
    case "done":
    case "changed": {
      const changed = data.kind === "changed";
      const render = (allowed: unknown, count: unknown, time: unknown) => {
        if (allowed !== true) { return "권한 없음"; }
        if (changed) { return timestamp(time); }
        return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count + "건" : "확인 불가";
      };
      return (changed ? "최종 변경 시각" : data.kind === "open" ? "남은 일" : "완료") + "\n서버 " +
        render(data.serverAllowed, data.serverCount, data.serverChanged) + " · PC " +
        render(data.pcAllowed, data.pcCount, data.pcChanged) + "\n" + timestamp(data.time) + " 확인 (한국 시각)";
    }
    default: return "조회만 가능합니다. /pc 업무별칭 남은 일, 완료 건수, 최종 변경 시각, /pcstatus, /pccancel 중 선택하세요.";
  }
}

async function deliver(user: string, deliveryId: unknown) {
  ensure(isDeviceId(deliveryId));
  const target = { user, id: deliveryId };
  const job = await rpc("claim", target);
  if (job.acquired !== true || job.state !== "sending") { return job.state; }
  ensure(typeof job.chat === "string" && /^[1-9]\d*$/.test(job.chat));
  const text = formatChannelReply(job);
  let state = "sent";
  let messageId: number | undefined;
  try {
    messageId = await sendChannelMessage(job.chat, text);
  } catch (error) {
    if (error instanceof TelegramSendError && error.retryAfter) {
      const deferred = await rpc("defer", { ...target, seconds: error.retryAfter });
      return deferred.state;
    }
    state = error instanceof TelegramSendError && error.blocked ? "failed" : "delivery_unknown";
  }
  const finished = await rpc("finish", { ...target, state, messageId });
  return finished.ok ? state : "delivery_unknown";
}

export async function receiveChannel(update: number, actor: string, chat: string, question: string, date: number, reply?: number, replyText?: string) {
  const value = await rpc("receive", { update, actor, chat, question, date, ...parseChannelMessage(question),
    ...(reply === undefined ? {} : { reply }), ...(replyText ? { replyHash: sha(replyText) } : {}) });
  if (value.state === "ready") {
    ensure(typeof value.user === "string");
    await deliver(value.user, value.id);
  }
  return value;
}

export async function channelAuth(identity: DeviceIdentity) {
  const { owner, deviceId, generation } = identity;
  const value = await rpc("auth", { user: owner, deviceId, generation });
  ensure(value.enabled === true, 403, "CHANNEL_DISABLED", "수신 설정이나 월 통신 한도를 확인해 주세요.");
}

export async function handleChannelDevice(action: "pull" | "result" | "share", identity: DeviceIdentity, body: Data) {
  const { owner, deviceId, generation } = identity;
  integer(body.revision);
  if (action === "pull") {
    exact(body, ["revision"]);
  } else if (action === "result") {
    exact(body, ["revision", "id", "count", "changedAt"]);
    ensure(isDeviceId(body.id));
    ensure(body.count === null || integer(body.count, 0) <= 1000000);
    ensure(body.changedAt === null || (typeof body.changedAt === "string" && Number.isFinite(Date.parse(body.changedAt)) &&
      new Date(body.changedAt).toISOString() === body.changedAt && Date.parse(body.changedAt) <= Date.now() + 60000));
  } else {
    exact(body, ["revision", "runId", "shareId"]);
    ensure(isDeviceId(body.runId) && isDeviceId(body.shareId));
  }
  const value = await rpc(action, { ...body, user: owner, deviceId, generation });
  if (action === "pull") {
    if (value.enabled !== true) { return { enabled: false, requests: [], warning: value.warning === true }; }
    const { ready, ...response } = value;
    if (Array.isArray(ready)) { await Promise.all(ready.map(key => deliver(owner, key))); }
    return response;
  }
  const state = value.state === "ready" ? await deliver(owner, value.id) : "cancelled";
  return action === "share" ? { state } : { ok: state !== "cancelled" };
}
