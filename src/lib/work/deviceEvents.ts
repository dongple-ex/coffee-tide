import "server-only";
import { communicationDecision, personalCliDecision, type DeviceBudget, type PersonalCliApproval, type PersonalCliRequest } from "./personalPolicy";
import { DAY, ensure, fingerprint, hashValue, id, integer, WorkError } from "./protocol";

const NOTICE_WINDOW = 120_000;
const START_WINDOW = 45_000;
const LEASE = 60_000;

interface ChannelRequest {
  owner: string;
  requestId: string;
  linkId: string;
  updateId: number;
  deviceId: string;
  generation: number;
  requestHash: string;
}

interface DeviceAuthority extends ChannelRequest {
  runId: string;
  preparedHash: string;
  billing: PersonalCliApproval;
  currentCli?: PersonalCliRequest;
  budget?: DeviceBudget;
  saveDocument: boolean;
  shareSummary: boolean;
}

export type DeviceEvent =
  | { kind: "offer" | "reissue" | "send" | "not_sent" | "uncertain" | "expire" }
  | { kind: "notice" | "approve"; revision: number; messageId: number; confirmationHash: string }
  | { kind: "start"; attemptId: string }
  | { kind: "renew"; attemptId: string }
  | { kind: "result"; attemptId: string; resultHash: string }
  | { kind: "sent"; messageId: number };

export interface DeviceReceipt {
  runId: string;
  requestKey: string;
  deadline: number;
  lastAt: number;
  lastSeq: number;
  lastEventHash?: string;
  phase: "received" | "notifying" | "notice_unknown" | "waiting" | "approved" | "running" | "unknown"
    | "ready" | "sending" | "sent" | "failed" | "delivery_unknown" | "expired";
  scopeHash?: string;
  confirmationHash?: string;
  noticeId?: number;
  noticeRevision?: number;
  sendingUntil?: number;
  confirmBy?: number;
  startBy?: number;
  attemptId?: string;
  leaseUntil?: number;
  resultHash?: string;
  deliverBy?: number;
  sends: number;
  messageId?: number;
}

interface Transition {
  receipt: DeviceReceipt;
  effect: "none" | "notify" | "launch" | "attach" | "send";
}

function requestKey(request: ChannelRequest) {
  return fingerprint([id(request.owner), id(request.requestId, 160), id(request.linkId), integer(request.updateId, 0),
    id(request.deviceId), integer(request.generation), hashValue(request.requestHash)]);
}

export function acceptDeviceRequest(prior: DeviceReceipt | undefined, request: ChannelRequest, runId: string, now: number): DeviceReceipt {
  const key = requestKey(request);
  if (prior) {
    ensure(prior.requestKey === key, 409, "REQUEST_KEY_REUSED", "기존 접수와 요청 정보가 다릅니다.");
    return prior;
  }
  return {
    runId: id(runId, 160), requestKey: key, deadline: integer(now, 0) + 600_000,
    lastAt: now, lastSeq: 0, phase: "received", sends: 0,
  };
}

export function advanceDeviceRequest(prior: DeviceReceipt, current: DeviceAuthority, event: DeviceEvent & { seq: number },
  now: number): Transition {
  ensure(prior.requestKey === requestKey(current) && current.runId === prior.runId, 403, "DEVICE_MISMATCH", "기기 연결을 다시 확인해 주세요.");
  ensure(typeof current.saveDocument === "boolean" && typeof current.shareSummary === "boolean" &&
    (current.saveDocument || current.shareSummary), 403, "OUTPUT_DENIED", "저장 또는 요약 공유를 먼저 허용하세요.");
  ensure(current.billing?.requestId === current.requestId && current.billing.executionHash === hashValue(current.preparedHash),
    403, "BILLING_SCOPE_CHANGED", "현재 요청의 결제 범위를 다시 확인해 주세요.");
  const scopeHash = fingerprint([current.billing, current.saveDocument, current.shareSummary]);
  ensure(prior.phase === "received" || prior.scopeHash === scopeHash, 409, "PREPARATION_CHANGED", "준비한 입력 또는 공개 범위가 달라졌습니다.");
  const digest = fingerprint(event);
  const seq = integer(event.seq);
  if (seq === prior.lastSeq && digest === prior.lastEventHash) { return { receipt: prior, effect: "none" }; }
  ensure(seq === prior.lastSeq + 1 && integer(now, 0) >= prior.lastAt, 409, "EVENT_CONFLICT", "이벤트 순번과 상태를 다시 확인해 주세요.");

  function next(phase: DeviceReceipt["phase"], fields: Partial<DeviceReceipt> = {}, effect: Transition["effect"] = "none"): Transition {
    return { receipt: { ...prior, phase, scopeHash, lastAt: now, lastSeq: seq, lastEventHash: digest, ...fields }, effect };
  }

  switch (prior.phase) {
    case "received":
    case "notice_unknown":
      if (event.kind === "expire" && now >= prior.deadline) { return next("expired"); }
      if ((prior.phase === "received" && event.kind === "offer") ||
        (prior.phase === "notice_unknown" && event.kind === "reissue" && prior.noticeRevision === 1)) {
        if (prior.deadline - now < NOTICE_WINDOW + START_WINDOW + 10_000) { return next("expired"); }
        return next("notifying", { noticeRevision: event.kind === "offer" ? 1 : 2 }, "notify");
      }
      break;
    case "notifying":
      if (event.kind === "expire" && now >= prior.deadline) { return next("expired"); }
      if (event.kind === "uncertain") { return next("notice_unknown"); }
      if (event.kind === "notice") {
        ensure(event.revision === prior.noticeRevision, 409, "NOTICE_CHANGED", "최신 안내를 확인해 주세요.");
        if (prior.deadline - now < NOTICE_WINDOW + START_WINDOW) { return next("expired"); }
        return next("waiting", {
          noticeId: integer(event.messageId), confirmationHash: hashValue(event.confirmationHash), confirmBy: now + NOTICE_WINDOW,
        });
      }
      break;
    case "waiting":
      if ((event.kind === "expire" || event.kind === "approve") && now >= integer(prior.confirmBy)) {
        return next("expired", { confirmationHash: undefined });
      }
      if (event.kind === "approve") {
        ensure(event.revision === prior.noticeRevision && integer(event.messageId) === prior.noticeId &&
          hashValue(event.confirmationHash) === prior.confirmationHash,
          403, "CONFIRMATION_MISMATCH", "원래 요청의 확인 안내를 사용해 주세요.");
        return next("approved", { confirmationHash: undefined, startBy: Math.min(prior.deadline, now + START_WINDOW) });
      }
      break;
    case "approved":
      if ((event.kind === "expire" || event.kind === "start") && now >= integer(prior.startBy)) { return next("expired"); }
      if (event.kind === "start") {
        ensure(current.budget && communicationDecision(current.budget, "start").allowed,
          429, "DEVICE_LIMIT", "기기 통신 한도를 확인해 주세요.");
        ensure(current.currentCli, 403, "CLI_UNVERIFIED", "PC의 계정과 결제 방식을 확인해 주세요.");
        const decision = personalCliDecision(current.currentCli, current.billing);
        if (!decision.allowed) { throw new WorkError(403, decision.reason, "실행 전 구독과 승인 범위를 다시 확인해 주세요."); }
        return next("running", { attemptId: id(event.attemptId), leaseUntil: now + LEASE }, "launch");
      }
      break;
    case "running":
      if (event.kind === "expire" && now >= integer(prior.leaseUntil)) { return next("unknown", { leaseUntil: undefined }); }
      if (event.kind === "renew" || event.kind === "result") {
        ensure(id(event.attemptId) === prior.attemptId, 409, "ATTEMPT_MISMATCH", "현재 실행 시도를 확인해 주세요.");
        if (now >= integer(prior.leaseUntil)) { return next("unknown", { leaseUntil: undefined }); }
        if (event.kind === "renew") { return next("running", { leaseUntil: now + LEASE }); }
        return next("ready", { leaseUntil: undefined, resultHash: hashValue(event.resultHash), deliverBy: now + DAY },
          current.saveDocument ? "attach" : "none");
      }
      break;
    case "ready":
      if ((event.kind === "expire" || event.kind === "send") && now >= integer(prior.deliverBy)) { return next("expired"); }
      if (event.kind === "send") {
        return next("sending", { sends: prior.sends + 1, sendingUntil: Math.min(integer(prior.deliverBy), now + LEASE) }, "send");
      }
      break;
    case "sending":
      if (event.kind === "uncertain" || now >= integer(prior.sendingUntil)) {
        return next("delivery_unknown", { sendingUntil: undefined });
      }
      if (event.kind === "not_sent") { return next(prior.sends === 1 ? "ready" : "failed", { sendingUntil: undefined }); }
      if (event.kind === "sent") { return next("sent", { messageId: integer(event.messageId), sendingUntil: undefined }); }
      break;
  }
  throw new WorkError(409, "INVALID_DEVICE_EVENT", "현재 상태에서 처리할 수 없는 요청입니다.");
}
