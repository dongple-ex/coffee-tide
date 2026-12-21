import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST, PUT } from "./route";

const auth = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/apiGuard", () => ({ requireSignedInUser: auth }));
vi.mock("@/lib/auth/google", () => ({ isGoogleConfigured: vi.fn(() => true) }));

const origin = "http://localhost:3000";
const id = randomUUID();

function request(method: "POST" | "PUT", headers: Record<string, string> = {}) {
  const body = { owner: id, connection: randomUUID(), epoch: randomUUID() };
  const input = method === "POST" ? { ...body, action: "read" } : {
    ...body, ticket: randomUUID(), version: null, selection: { key: "format", value: "table", days: 7 }, approved: true,
  };
  return new NextRequest(origin + "/api/drive-memo/memory", {
    method, headers: { origin, "content-type": "application/json", "x-coffeetide-memo": "1", ...headers },
    body: JSON.stringify(input),
  });
}

beforeEach(() => {
  const subject = randomUUID();
  auth.mockResolvedValue({
    ok: true, user: { id, identities: [{ provider: "google", identity_data: { sub: subject } }] },
    supabase: { auth: { getClaims: async () => ({ data: { claims: { sub: id, session_id: randomUUID() } } }) } },
  });
  vi.stubEnv("INTEGRATION_ENCRYPTION_SECRET", randomUUID());
  vi.stubEnv("DRIVE_MEMO_PILOT_USER_IDS", id);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected network request"); }));
});

afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  auth.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("AI 기억 저장·조회 경로", () => {
  it.each(["POST", "PUT"] as const)("외부 출처와 잘못된 요청 형식은 %s 처리 전에 거부한다", async method => {
    const route = method === "POST" ? POST : PUT;
    expect((await route(request(method, { origin: "http://localhost:3001" }))).status).toBe(403);
    expect((await route(request(method, { "x-coffeetide-memo": "" }))).status).toBe(400);
    expect((await route(request(method, { "content-type": "text/plain" }))).status).toBe(400);
    expect((await route(request(method, { "content-length": "5000" }))).status).toBe(400);
    expect(auth).not.toHaveBeenCalled();
  });

  it("로그인 사용자와 세션의 주체가 다르면 Google 계정 확인 전에 거절한다", async () => {
    auth.mockResolvedValue({
      ok: true, user: { id },
      supabase: { auth: { getClaims: async () => ({ data: { claims: { sub: randomUUID(), session_id: randomUUID() } } }) } },
    });
    for (const result of [await GET(), await POST(request("POST")), await PUT(request("PUT"))]) {
      expect(result.status).toBe(401);
      expect(await result.json()).toEqual({ error: "auth" });
    }
  });

  it.each(["auth", "disabled", "account"])("%s 거절 시 개인 자료와 소유자 표식을 노출하지 않는다", async error => {
    if (error === "auth") { auth.mockResolvedValue({ ok: false }); }
    if (error === "disabled") { vi.stubEnv("DRIVE_MEMO_PILOT_USER_IDS", randomUUID()); }
    if (error === "account") {
      auth.mockResolvedValue({
        ok: true, user: { id },
        supabase: { auth: { getClaims: async () => ({ data: { claims: { sub: id, session_id: randomUUID() } } }) } },
      });
    }
    for (const result of [await GET(), await POST(request("POST")), await PUT(request("PUT"))]) {
      expect(result.status).toBe(error === "auth" ? 401 : 403);
      expect(result.headers.get("cache-control")).toContain("no-store");
      expect(await result.json()).toEqual({ error });
    }
  });
});
