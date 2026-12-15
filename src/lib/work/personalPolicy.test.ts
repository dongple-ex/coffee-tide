import { describe, expect, it } from "vitest";
import {
  communicationDecision, dueDevicePoll, personalCliDecision,
  type PersonalCliRequest, type PersonalCliApproval,
} from "./personalPolicy";

const scope = {
  requestId: "sample-request", provider: "codex_cli", accountGeneration: 2, billingRevision: 3, executionHash: "a".repeat(64),
} as const;
const approval: PersonalCliApproval = { ...scope, confirmUnknownRemaining: false };
const request: PersonalCliRequest = {
  ...scope, account: { loggedIn: true, authMethod: "ChatGPT" }, billingMode: "subscription", apiKeyOverride: false, extraCharges: "blocked",
  remaining: "available", modelAllowed: true, trigger: "direct", alreadyStarted: false,
};
const month = { limit: 110, cleanupReserve: 10, used: 70, reserved: 9 };

describe("개인용 업무 CLI의 실행 직전 비용 확인", () => {
  it("이번 요청과 일치하는 본인 구독만 허용한다", () => {
    expect(personalCliDecision(request, approval)).toEqual({ allowed: true, warning: null });
    const claude = { ...request, provider: "claude_cli", account: { loggedIn: true, authMethod: "Claude 구독" } } as const;
    expect(personalCliDecision(claude, { ...approval, provider: "claude_cli" }).allowed).toBe(true);
    expect(personalCliDecision(request, null).allowed).toBe(false);
    expect(personalCliDecision(claude, approval).allowed).toBe(false);
    expect(personalCliDecision({ ...request, account: claude.account }, approval).allowed).toBe(false);
  });

  it("같은 질문도 인증·설정 변경, 자동 호출과 재시도에는 실행을 허용하지 않는다", () => {
    const changes: Partial<PersonalCliRequest>[] = [
      { account: { loggedIn: null } }, { account: { loggedIn: false, authMethod: "ChatGPT" } },
      { account: { loggedIn: true, authMethod: "API 키" } }, { billingMode: "api" }, { billingMode: "unknown" },
      { apiKeyOverride: true }, { apiKeyOverride: null }, { remaining: "exhausted" }, { modelAllowed: false },
      { trigger: "automatic" }, { trigger: "fallback" }, { alreadyStarted: true }, { accountGeneration: 3 },
      { billingRevision: 4 }, { requestId: "another-request" }, { executionHash: "b".repeat(64) },
    ];
    const allowed = changes.filter(change => personalCliDecision({ ...request, ...change }, approval).allowed);
    expect(allowed).toEqual([]);
  });

  it("구독으로 로그인해도 추가 결제가 가능하거나 차단 여부를 모르면 실행하지 않는다", () => {
    for (const extraCharges of ["possible", "unknown", undefined] as const) {
      const candidate = { ...request, extraCharges, allowUnknownRemaining: true };
      expect(personalCliDecision(candidate, { ...approval, confirmUnknownRemaining: true }).allowed).toBe(false);
    }
  });

  it("값이 서로 같더라도 확인할 수 없는 계정 세대·개정·지문은 차단한다", () => {
    for (const change of [{ accountGeneration: 0 }, { billingRevision: -1 }, { executionHash: "" }, { requestId: "" }]) {
      expect(personalCliDecision({ ...request, ...change }, { ...approval, ...change }).allowed).toBe(false);
    }
  });

  it("잔여량만 모를 때 기본 차단하고 허용 설정과 일회 확인이 모두 있으면 경고한다", () => {
    const uncertain = { ...request, remaining: "unknown" } as const;
    const accepted = { ...approval, confirmUnknownRemaining: true };
    expect(personalCliDecision(uncertain, accepted)).toEqual({ allowed: false, reason: "UNKNOWN_REMAINING" });
    const warn = { ...uncertain, allowUnknownRemaining: true };
    expect(personalCliDecision(warn, approval)).toEqual({ allowed: false, reason: "CONFIRM_REMAINING" });
    expect(personalCliDecision(warn, accepted)).toEqual({ allowed: true, warning: "UNKNOWN_REMAINING" });
    expect(personalCliDecision({ ...warn, apiKeyOverride: null }, accepted).allowed).toBe(false);
    expect(personalCliDecision({ ...warn, billingMode: "unknown" }, accepted).allowed).toBe(false);
  });
});

describe("등록 PC 통신 상한", () => {
  it("사용량과 미정산 예약을 합쳐 정리 여유를 뺀 80%와 100%를 판정한다", () => {
    expect(communicationDecision({ ...month, reserved: 8 }, "poll")).toEqual({ allowed: true, status: "normal" });
    expect(communicationDecision(month, "approval")).toEqual({ allowed: true, status: "warning" });
    expect(communicationDecision({ ...month, used: 90 }, "renewal", 2).allowed).toBe(false);
    expect(communicationDecision({ ...month, used: 90 }, "poll")).toEqual({ allowed: true, status: "stopped" });
    const full = { ...month, used: 91 };
    for (const kind of ["poll", "approval", "renewal", "start", "delivery"] as const) {
      expect(communicationDecision(full, kind)).toEqual({ allowed: false, status: "stopped" });
    }
    expect(communicationDecision(full, "stop").allowed).toBe(true);
    expect(communicationDecision(full, "cleanup", 10).allowed).toBe(true);
    expect(communicationDecision(full, "cleanup", 11).allowed).toBe(false);
  });

  it("허용량이 없거나 지표가 잘못된 경우 자동 통신을 열지 않는다", () => {
    for (const value of [null, 0, -1, NaN, Infinity, 1.5]) {
      expect(communicationDecision({ ...month, limit: value }, "start").allowed).toBe(false);
    }
    for (const change of [{ used: -1 }, { reserved: NaN }, { cleanupReserve: -1 }, { cleanupReserve: 111 }]) {
      expect(communicationDecision({ ...month, ...change }, "poll").allowed).toBe(false);
    }
    for (const units of [0, -1, Infinity, 1.5]) {
      expect(communicationDecision(month, "poll", units).allowed).toBe(false);
    }
  });

  it("가상 30일 동안 5분 기본 확인과 10분마다 두 건인 인증 요청을 따로 집계한다", () => {
    const clock = Date.UTC(2026, 10, 1);
    let last: number | null = null;
    let polls = 0, renewals = 0;
    for (let t = 0; t < 30 * 86_400_000; t += 15_000) {
      if (dueDevicePoll(clock + t, last) === "poll") {
        last = clock + t;
        polls++;
      }
      if (t % 600_000 === 0) { renewals += 2; }
    }
    expect({ polls, renewals }).toEqual({ polls: 8_640, renewals: 8_640 });
    expect(dueDevicePoll(clock - 1, clock)).toBeNull();
  });

  it("중지·재시작 후 지연된 조회를 몰아서 실행하지 않고 확인 기한 뒤 추가 조회는 한 건만 둔다", () => {
    const sentAt = Date.UTC(2026, 10, 1);
    const late = sentAt + 120_000;
    const partial = { sentAt, state: "pending", checks: 2, lastCheckAt: sentAt + 35_000 } as const;
    expect(dueDevicePoll(late, sentAt, partial)).toBeNull();
    expect(dueDevicePoll(late + 1, sentAt, partial)).toBe("approval");
    expect(dueDevicePoll(late + 20_000, sentAt, { ...partial, checks: 3, lastCheckAt: late + 1 })).toBeNull();
    expect(dueDevicePoll(late + 20_000, sentAt, { ...partial, checks: 8 })).toBeNull();
    expect(dueDevicePoll(sentAt + 1_800_000, sentAt, partial)).toBe("poll");
    expect(dueDevicePoll(sentAt + 1_800_001, sentAt + 1_800_000, partial)).toBeNull();
  });

  it("확인 안내 후 최대 8회만 추가 확인하며 승인·취소·기한 경과 뒤에는 따라잡지 않는다", () => {
    const sentAt = Date.UTC(2026, 10, 1);
    const pending = { sentAt, checks: 0, lastCheckAt: null as number | null, state: "pending" as const };
    const times: number[] = [];
    for (let elapsed = 0; elapsed < 160_000; elapsed++) {
      const now = sentAt + elapsed;
      if (dueDevicePoll(now, sentAt, pending) === "approval") {
        times.push(elapsed);
        pending.checks++;
        pending.lastCheckAt = now;
      }
    }
    expect(times).toEqual([15_000, 30_000, 45_000, 60_000, 75_000, 90_000, 105_000, 120_001]);
    const fresh = { ...pending, checks: 0, lastCheckAt: null };
    for (const state of ["approved", "cancelled", "expired"] as const) {
      expect(dueDevicePoll(sentAt + 16_000, sentAt, { ...fresh, state })).toBeNull();
    }
    expect(dueDevicePoll(sentAt + 166_000, sentAt, fresh)).toBeNull();
    expect(dueDevicePoll(sentAt + 95_000, sentAt, { ...fresh, checks: 1, lastCheckAt: sentAt + 94_000 })).toBeNull();
  });
});
