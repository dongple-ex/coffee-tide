import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notifyWork, workDestination } from "./notify";
import type { Run } from "./records";

const { send, get, enabled } = vi.hoisted(() => ({ send: vi.fn(), get: vi.fn(), enabled: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("../push/sender", () => ({ sendPush: send, isPushConfigured: enabled }));
vi.mock("../push/store", () => ({ getProfile: get }));

const endpoint = "https://example.invalid/subscription/" + randomBytes(24).toString("base64url");
const profile = { endpoint, createdAt: new Date().toISOString(), subscription: { endpoint } };
const owner = "member";
const requestId = "test-request";
async function saved() {
  return { scope: { notification: await workDestination(owner, requestId, endpoint) }, request_id: requestId, run_id: "private-result" } as Run;
}

describe("명시적으로 신청한 완료 알림", () => {
  beforeEach(() => {
    vi.stubEnv("SESSION_ENCRYPTION_SECRET", randomBytes(32).toString("hex"));
    vi.stubEnv("WORK_CANVAS_USERS", owner);
    get.mockResolvedValue(profile);
    enabled.mockReturnValue(true);
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

  it("신청하지 않거나 미등록인 구독으로 발송하지 않는다", async () => {
    expect(await workDestination(owner, requestId, undefined)).toBeUndefined();
    expect(get).not.toHaveBeenCalled();
    await expect(workDestination(owner, requestId, "invalid")).rejects.toThrow();
    get.mockResolvedValue(undefined);
    await expect(saved()).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it("구독 주소를 암호화하고 요청별로 격리한다", async () => {
    const run = await saved();
    expect(run.scope.notification).not.toContain(endpoint);
    await notifyWork("other", run, async () => true);
    await notifyWork(owner, { ...run, request_id: "other" }, async () => true);
    await notifyWork(owner, run, async () => false);
    get.mockResolvedValue({ ...profile, createdAt: "changed" });
    await notifyWork(owner, run, async () => true);
    expect(send).not.toHaveBeenCalled();
  });

  it("일시 실패 때 알림만 한 번 재시도하고 본문과 ID를 보내지 않는다", async () => {
    const run = await saved();
    const visible = vi.fn().mockResolvedValue(true);
    send.mockResolvedValueOnce("transient").mockResolvedValue("sent");
    await notifyWork(owner, run, visible);
    expect(send).toHaveBeenCalledTimes(2);
    expect(visible).toHaveBeenCalledTimes(2);
    const payload = send.mock.calls[0][1];
    expect(payload).toEqual({ title: "CoffeeTide", body: "요청한 결과를 앱에서 확인해 주세요.", url: "/", tag: expect.stringMatching(/^work-[0-9a-f]{24}$/) });
    expect(send.mock.calls[1][1]).toEqual(payload);
    for (const raw of [endpoint, run.run_id, requestId, owner]) { expect(JSON.stringify(payload)).not.toContain(raw); }
  });

  it("재검증에서 권한이 사라지면 재시도하지 않는다", async () => {
    send.mockResolvedValue("transient");
    await notifyWork(owner, await saved(), vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false));
    expect(send).toHaveBeenCalledTimes(1);
  });
});
