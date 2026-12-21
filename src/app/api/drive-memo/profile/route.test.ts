import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, PUT } from "./route";

const auth = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/apiGuard", () => ({ requireSignedInUser: auth }));
vi.mock("@/lib/auth/google", () => ({ isGoogleConfigured: vi.fn(() => true) }));
vi.mock("@upstash/redis", () => ({ Redis: class {
  get(key: string) { return key.endsWith(":generation") ? "paused:" + randomUUID() : null; }
} }));

const origin = "http://localhost:3000";
const id = randomUUID();

function put(headers: Record<string, string> = {}) {
  return PUT(new NextRequest(origin + "/api/drive-memo/profile", {
    method: "PUT", headers: { origin, "content-type": "application/json", "x-coffeetide-memo": "1", ...headers },
    body: JSON.stringify({ text: "{}", version: null, ticket: randomUUID() }),
  }));
}

beforeEach(() => {
  const subject = randomUUID();
  auth.mockResolvedValue({
    ok: true, user: { id, identities: [{ provider: "google", identity_data: { sub: subject } }] },
    supabase: { auth: { getClaims: async () => ({ data: { claims: { sub: id, session_id: randomUUID() } } }) } },
  });
  vi.stubEnv("INTEGRATION_ENCRYPTION_SECRET", randomUUID());
  vi.stubEnv("DRIVE_MEMO_PILOT_USER_IDS", id);
  vi.stubEnv("UPSTASH_REDIS_REST_URL", origin);
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", randomUUID());
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected network request"); }));
});

afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  auth.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("개인 프로필 경로", () => {
  it("다른 출처, 전용 헤더 누락, 잘못된 형식과 초과 크기는 로그인 조회 전에 거부한다", async () => {
    expect((await put({ origin: "http://localhost:3001" })).status).toBe(403);
    expect((await put({ "x-coffeetide-memo": "" })).status).toBe(400);
    expect((await put({ "content-type": "text/plain" })).status).toBe(400);
    expect((await put({ "content-length": "100001" })).status).toBe(400);
    expect(auth).not.toHaveBeenCalled();
  });

  it("로그인하지 않은 계정은 읽기와 쓰기가 모두 차단된다", async () => {
    auth.mockResolvedValue({ ok: false });
    for (const response of [await GET(), await put()]) {
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "auth" });
    }
  });

  it("비시범 계정은 소유자와 본문을 받지 않는다", async () => {
    vi.stubEnv("DRIVE_MEMO_PILOT_USER_IDS", randomUUID());
    for (const response of [await GET(), await put()]) {
      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(await response.json()).toEqual({ error: "disabled" });
    }
  });

  it("시범 계정이 연결을 해제한 상태에서는 본문·저장 표식이 없고 메모 형식 쓰기도 거부한다", async () => {
    const response = await GET();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ owner: expect.any(String), connected: false, paused: true });
    expect((await put()).status).toBe(400);
  });
});
