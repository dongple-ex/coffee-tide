import { randomUUID } from "node:crypto";
import { NextRequest, type NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => new Map<string, string>());
const db = vi.hoisted(() => ({ signedIn: false, remove: vi.fn(), user: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => jar.has(name) ? { name, value: jar.get(name) } : undefined,
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: async () => db.signedIn ? {
    auth: { getUser: db.user },
  } : null,
  createAdminSupabaseClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ data: [], error: null, limit: async () => ({ error: null }) }) }),
      delete: () => ({ eq: () => ({ eq: db.remove }) }),
    }),
  }),
}));
vi.mock("@/lib/ai/gemini", () => ({ classifyTasks: async (items: unknown[]) => ({ items }) }));
vi.mock("@/lib/youtube/rateLimit", () => ({ isApiRateLimited: () => false }));

import { ImapAuthError, ImapMailAdapter } from "@/lib/adapters/imapMail";
import { readSessionWithIntegrations } from "@/lib/auth/integrationStore";
import { encryptSession, SESSION_COOKIE } from "@/lib/auth/session";
import { GET as poll } from "@/app/api/mails/route";
import { POST } from "./[provider]/route";

function apply(response: NextResponse) {
  for (const { name, value } of response.cookies.getAll()) {
    if (value) {
      jar.set(name, value);
    } else {
      jar.delete(name);
    }
  }
}

function request(path: string, body?: object) {
  return new NextRequest(`http://localhost/api/${path}`, {
    headers: { cookie: [...jar].map(([key, value]) => `${key}=${value}`).join("; ") },
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
  });
}

function change(action: "disconnect" | "connect", email?: string) {
  return POST(request("auth/mail/naver", { action, email, password: email ? randomUUID() : undefined }), {
    params: Promise.resolve({ provider: "naver" }),
  });
}

describe("IMAP 연결 변경과 자동 수집", () => {
  beforeEach(() => {
    vi.stubEnv("MOCK_MODE", "false");
    vi.stubEnv("SESSION_ENCRYPTION_SECRET", randomUUID());
    db.signedIn = false;
    db.user.mockResolvedValue({ data: { user: { id: "fixture", email: "user@example.test" } } });
    jar.clear();
    jar.set(SESSION_COOKIE, encryptSession({
      userEmail: "user@example.test",
      createdAt: new Date().toISOString(),
      naverEmail: "barista@naver.com",
      naverImapUser: "barista",
      naverImapPassword: randomUUID(),
    }));
    vi.spyOn(ImapMailAdapter.prototype, "verify").mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("인증이 만료되고 쿠키에도 메일 정보가 없으면 해제 성공으로 처리하지 않는다", async () => {
    jar.set(SESSION_COOKIE, encryptSession({ userEmail: "user@example.test", createdAt: new Date().toISOString() }));
    db.signedIn = true;
    db.user.mockResolvedValue({ data: { user: null }, error: { name: "AuthSessionMissingError" } });
    expect((await change("disconnect")).status).toBe(503);
  });

  it("연동 저장소를 조회한 뒤 로그인이 풀려도 해제 완료로 응답하지 않는다", async () => {
    db.signedIn = true;
    db.user.mockResolvedValueOnce({ data: { user: { id: "fixture", email: "user@example.test" } } })
      .mockResolvedValueOnce({ data: { user: null }, error: { name: "AuthSessionMissingError" } });
    const res = await change("disconnect");
    expect(res.status).toBe(503);
    expect(res.headers.has("set-cookie")).toBe(false);
  });

  it.each(["42501", "PGRST205"])("DB 삭제 실패(%s)를 쿠키 전용 해제로 처리하지 않는다", async (code) => {
    db.signedIn = true;
    db.remove.mockResolvedValue({ error: { code } });
    const res = await change("disconnect");
    expect(db.remove).toHaveBeenCalledWith("provider", "naver");
    expect(res.status).toBe(503);
    expect(res.headers.has("set-cookie")).toBe(false);
  });

  it.each([false, true])("오래된 수집 응답을 마지막에 적용해도 최신 연결을 유지한다 (교체 %s)", async (replace) => {
    const started = Promise.withResolvers<void>();
    const delayed = Promise.withResolvers<[]>();
    const collect = vi.spyOn(ImapMailAdapter.prototype, "fetchRecent").mockImplementationOnce(() => {
      started.resolve();
      return delayed.promise;
    }).mockResolvedValue([]);
    const pending = poll(request("mails"));
    await started.promise;
    const disconnected = await change("disconnect");
    expect(disconnected.ok).toBe(true);
    apply(disconnected);
    expect((await readSessionWithIntegrations())?.naverEmail).toBeUndefined();
    if (replace) {
      const connected = await change("connect", "replacement");
      expect(connected.ok).toBe(true);
      apply(connected);
    }
    delayed.resolve([]);
    apply(await pending);
    const expected = replace ? "replacement@naver.com" : undefined;
    expect((await readSessionWithIntegrations())?.naverEmail).toBe(expected);
    const next = await poll(request("mails"));
    expect((await next.json()).connections.naver).toBe(replace);
    expect(collect).toHaveBeenCalledTimes(replace ? 2 : 1);
  });

  it("같은 주소로 재연결한 뒤 도착한 이전 인증 거절로 자동 수집이 중단되지 않는다", async () => {
    const collect = vi.spyOn(ImapMailAdapter.prototype, "fetchRecent")
      .mockRejectedValueOnce(new ImapAuthError("naver"))
      .mockResolvedValue([]);
    const delayed = await poll(request("mails"));
    apply(await change("connect", "barista"));
    apply(delayed);
    const fresh = await poll(request("mails"));
    expect((await fresh.json()).connections.naver).toBe(true);
    expect(collect).toHaveBeenCalledTimes(2);
  });

  it("인증 거절 후 자동 수집을 제한하고 명시적으로 다시 연결하면 즉시 수집한다", async () => {
    const collect = vi.spyOn(ImapMailAdapter.prototype, "fetchRecent")
      .mockRejectedValueOnce(new ImapAuthError("naver"))
      .mockResolvedValue([]);
    const rejected = await poll(request("mails"));
    apply(rejected);
    const paused = await poll(request("mails"));
    apply(paused);
    expect(collect).toHaveBeenCalledTimes(1);
    const data = await paused.json();
    expect(data.connections).toMatchObject({ naver: false, naverEmail: "barista@naver.com" });
    expect(data.errors.naver).toContain("앱 비밀번호");
    expect(rejected.cookies.get("ct_imap_retry_naver")).toMatchObject({ httpOnly: true, maxAge: 300 });
    expect(paused.cookies.has("ct_imap_retry_naver")).toBe(false);
    apply(await change("connect", "barista"));
    const resumed = await poll(request("mails"));
    expect((await resumed.json()).connections.naver).toBe(true);
    expect(collect).toHaveBeenCalledTimes(2);
  });
});
