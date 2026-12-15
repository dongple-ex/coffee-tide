import { describe, expect, it, vi } from "vitest";
import { acceptDeviceRequest, advanceDeviceRequest, type DeviceEvent, type DeviceReceipt } from "./deviceEvents";
import { fingerprint } from "./protocol";
import type { PersonalCliRequest } from "./personalPolicy";

vi.mock("server-only", () => ({}));

const request = {
  owner: "owner", requestId: "request", linkId: "personal", updateId: 91, deviceId: "pc", generation: 2,
  requestHash: fingerprint({ task: "example", question: "sample" }),
};
const preparedHash = fingerprint({ revision: 3, provider: "subscription" });
const billing = {
  requestId: "request", provider: "codex_cli", accountGeneration: 2, billingRevision: 1,
  executionHash: preparedHash, confirmUnknownRemaining: false,
} as const;
const currentCli: PersonalCliRequest = {
  ...billing, account: { loggedIn: true, authMethod: "ChatGPT" }, billingMode: "subscription", apiKeyOverride: false, extraCharges: "blocked",
  remaining: "available", modelAllowed: true, trigger: "direct", alreadyStarted: false,
};
const authority = {
  ...request, runId: "run", preparedHash, billing, currentCli,
  budget: { limit: 101, used: 0, reserved: 0, cleanupReserve: 1 },
  saveDocument: true, shareSummary: true,
};
const notice = { kind: "notice", revision: 1, messageId: 11, confirmationHash: fingerprint("confirmation") } as const;
const approval = { ...notice, kind: "approve" } as const;
const start = { kind: "start", attemptId: "attempt" } as const;
const result = { kind: "result", attemptId: start.attemptId, resultHash: fingerprint("sample result") } as const;

function accept() {
  return acceptDeviceRequest(undefined, request, authority.runId, 0);
}

function step(state: DeviceReceipt, event: DeviceEvent, now: number, seq = state.lastSeq + 1) {
  return advanceDeviceRequest(state, authority, { ...event, seq }, now);
}

function notified(sentAt = 20_000) {
  const offered = step(accept(), { kind: "offer" }, 10_000);
  expect(offered.effect).toBe("notify");
  return step(offered.receipt, notice, sentAt).receipt;
}

function running() {
  const approved = step(notified(), approval, 30_000);
  return step(approved.receipt, start, 40_000).receipt;
}

function ready() {
  return step(running(), result, 50_000).receipt;
}

describe("가상 PC 요청의 접수와 확인", () => {
  it("같은 업데이트는 원래 실행을 유지하고 다른 요청과 소유자를 거절한다", () => {
    const first = accept();
    expect(acceptDeviceRequest(first, request, "other", 9_000)).toBe(first);
    expect(acceptDeviceRequest(first, request, "other", 9_000).deadline).toBe(600_000);
    expect(() => acceptDeviceRequest(first, { ...request, requestHash: fingerprint("changed") }, "other", 8_000)).toThrow();
    expect(() => acceptDeviceRequest(first, { ...request, owner: "other" }, "other", 8_000)).toThrow();
  });

  it("안내 전 175초, 메시지 ID 저장 뒤 165초의 여유가 있어야 한다", () => {
    const offer = step(accept(), { kind: "offer" }, 425_000);
    expect(offer.effect).toBe("notify");
    expect(step(accept(), { kind: "offer" }, 425_001).receipt.phase).toBe("expired");
    expect(step(offer.receipt, notice, 435_000).receipt.phase).toBe("waiting");
    expect(step(offer.receipt, notice, 435_001).receipt.phase).toBe("expired");
    expect(step(offer.receipt, { kind: "uncertain" }, 430_000).receipt.phase).toBe("notice_unknown");
    expect(() => step(offer.receipt, approval, 430_000)).toThrow();
  });

  it("안내 발송 미확인 뒤에는 본인의 명시적인 재발급 한 번만 허용한다", () => {
    const first = step(accept(), { kind: "offer" }, 20_000).receipt;
    const lost = step(first, { kind: "uncertain" }, 30_000).receipt;
    expect(() => step(lost, { kind: "offer" }, 35_000)).toThrow();
    const second = step(lost, { kind: "reissue" }, 40_000);
    expect(second.receipt.deadline).toBe(first.deadline);
    expect(second.effect).toBe("notify");
    expect(() => step(second.receipt, notice, 45_000)).toThrow();
    const waiting = step(second.receipt, { ...notice, revision: 2, messageId: 22 }, 45_000).receipt;
    expect(() => step(waiting, approval, 46_000)).toThrow();
    const lostAgain = step(second.receipt, { kind: "uncertain" }, 45_000).receipt;
    expect(() => step(lostAgain, { kind: "reissue" }, 46_000)).toThrow();
    expect(step(lost, { kind: "reissue" }, 590_000).receipt.phase).toBe("expired");
  });

  it("승인 120초는 수락된 메시지 ID를 저장한 때부터 세며 승인 후 45초에 마감한다", () => {
    const waiting = notified(50_000);
    const approved = step(waiting, approval, 169_000).receipt;
    expect(approved.confirmationHash).toBeUndefined();
    expect(step(approved, start, 213_999).effect).toBe("launch");
    expect(step(approved, start, 214_000).receipt.phase).toBe("expired");
    expect(step(waiting, approval, 170_000).receipt.phase).toBe("expired");
    expect(() => step(waiting, { ...approval, messageId: 13 }, 70_000)).toThrow();
    expect(() => step(waiting, { ...approval, confirmationHash: fingerprint("other") }, 70_000)).toThrow();
    expect(() => step(waiting, start, 70_000)).toThrow();
  });

  it("텔레그램 승인 뒤에도 시작 직전 개인 결제 근거와 통신 한도를 다시 검증한다", () => {
    const approved = step(notified(), approval, 30_000).receipt;
    for (const change of [
      { currentCli: { ...currentCli, extraCharges: "unknown" as const } },
      { currentCli: undefined }, { budget: undefined }, { budget: { ...authority.budget, used: 100 } },
      { currentCli: { ...currentCli, apiKeyOverride: true } }, { currentCli: { ...currentCli, remaining: "exhausted" as const } },
      { currentCli: { ...currentCli, trigger: "fallback" as const } },
      { currentCli: { ...currentCli, billingRevision: 2 }, billing: { ...billing, billingRevision: 2 } },
    ]) {
      expect(() => advanceDeviceRequest(approved, { ...authority, ...change }, { ...start, seq: 4 }, 31_000)).toThrow();
    }
    expect(approved.phase).toBe("approved");
    expect(step(approved, start, 32_000).effect).toBe("launch");
  });

  it("승인 뒤 바뀐 계정·요청·기기 세대·범위·결과 권한을 거절한다", () => {
    const approved = step(notified(), approval, 30_000).receipt;
    for (const change of [{ owner: "second" }, { linkId: "new" }, { updateId: 99 }, { deviceId: "different" },
      { generation: 1 }, { requestHash: fingerprint("other") }, { runId: "other" },
      { preparedHash: fingerprint("different billing") }, { saveDocument: false }]) {
      expect(() => advanceDeviceRequest(approved, { ...authority, ...change }, { ...start, seq: 4 }, 40_000)).toThrow();
    }
    expect(() => advanceDeviceRequest(accept(), { ...authority, saveDocument: false, shareSummary: false },
      { kind: "offer", seq: 1 }, 10_000)).toThrow();
  });
});

describe("가상 PC 요청의 응답 유실과 순서", () => {
  it("승인·시작·결과·발송의 응답을 모두 잃어도 동일 요청에 한 번만 효과를 낸다", () => {
    let state = notified();
    const effects: string[] = [];
    const events: DeviceEvent[] = [approval, start, result, { kind: "send" }, { kind: "sent", messageId: 23 }];
    for (const [i, event] of events.entries()) {
      const now = 30_000 + i * 1_000;
      const next = step(state, event, now);
      state = next.receipt;
      effects.push(next.effect);
      const duplicate = step(state, event, now + 1, state.lastSeq);
      expect(duplicate.effect).toBe("none");
      expect(duplicate.receipt).toBe(state);
      expect(acceptDeviceRequest(state, request, "new-run", now + 1)).toBe(state);
    }
    expect(effects).toEqual(["none", "launch", "attach", "send", "none"]);
    expect(state).toMatchObject({ runId: "run", phase: "sent", messageId: 23, resultHash: result.resultHash });
    expect(() => step(state, { kind: "send" }, 60_000)).toThrow();
  });

  it("다른 시도·역순·건너뛴 순번·동일 순번의 다른 본문으로 갱신하지 않는다", () => {
    const run = running();
    expect(() => step(run, { ...result, attemptId: "other" }, 60_000)).toThrow();
    expect(() => step(run, result, 60_000, run.lastSeq - 1)).toThrow();
    expect(() => step(run, result, 60_000, run.lastSeq + 2)).toThrow();
    expect(() => step(run, start, 60_000)).toThrow();
    expect(() => step(run, result, 39_999)).toThrow();
    const stored = step(run, result, 60_000).receipt;
    expect(() => step(stored, { ...result, resultHash: fingerprint("other") }, 61_000, stored.lastSeq)).toThrow();
  });

  it("갱신은 실행권을 재발급하지 않으며 만료된 시도는 미확인으로 남긴다", () => {
    const run = running();
    const renewal = { kind: "renew", attemptId: start.attemptId } as const;
    const renewed = step(run, renewal, 60_000);
    expect(renewed.effect).toBe("none");
    expect(step(renewed.receipt, result, 100_000).effect).toBe("attach");
    const lost = step(run, result, 100_000);
    expect(lost.receipt.phase).toBe("unknown");
    expect(lost.effect).toBe("none");
    expect(() => step(lost.receipt, start, 101_000)).toThrow();
    expect(() => step(lost.receipt, result, 101_000)).toThrow();
    expect(step(run, renewal, 100_000).receipt.phase).toBe("unknown");
  });

  it("PC가 응답하지 않아도 확인값과 기한이 끝나면 더 이상 사용하지 못한다", () => {
    const waiting = notified();
    expect(() => step(waiting, { kind: "expire" }, 139_999)).toThrow();
    const ended = step(waiting, { kind: "expire" }, 140_000).receipt;
    expect(ended.phase).toBe("expired");
    expect(ended.confirmationHash).toBeUndefined();
    const timedOut = step(running(), { kind: "expire" }, 100_000);
    expect(timedOut.receipt.phase).toBe("unknown");
    expect(timedOut.effect).toBe("none");
    expect(step(accept(), { kind: "expire" }, 600_000).receipt.phase).toBe("expired");
    const sending = step(ready(), { kind: "send" }, 60_000).receipt;
    expect(step(sending, { kind: "expire" }, 120_000).receipt.phase).toBe("delivery_unknown");
  });

  it("저장 비허용 시 카드를 만들지 않고 회신만 준비한다", () => {
    let current = accept();
    for (const [i, event] of ([{ kind: "offer" }, notice, approval, start, result] as const).entries()) {
      const next = advanceDeviceRequest(current, { ...authority, saveDocument: false }, { ...event, seq: i + 1 }, 1_000 * (i + 1));
      expect(next.effect).not.toBe("attach");
      current = next.receipt;
    }
    expect(current.phase).toBe("ready");
  });

  it("확실한 발송 전 실패는 한 번만 재시도하고 발송 미확인은 자동 재발송하지 않는다", () => {
    const first = step(ready(), { kind: "send" }, 60_000);
    const retry = step(first.receipt, { kind: "not_sent" }, 61_000);
    expect(retry.receipt.phase).toBe("ready");
    const second = step(retry.receipt, { kind: "send" }, 62_000);
    expect(step(second.receipt, { kind: "not_sent" }, 63_000).receipt.phase).toBe("failed");
    const uncertain = step(first.receipt, { kind: "uncertain" }, 61_000);
    expect(uncertain.receipt.phase).toBe("delivery_unknown");
    expect(() => step(uncertain.receipt, { kind: "send" }, 62_000)).toThrow();
    expect(() => step(uncertain.receipt, start, 62_000)).toThrow();
    expect(step(ready(), { kind: "send" }, 50_000 + 86_400_000).receipt.phase).toBe("expired");
  });
});
