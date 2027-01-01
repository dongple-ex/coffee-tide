import { beforeEach, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { GET, POST } from "./route";

const mocks = vi.hoisted(() => ({ read: vi.fn(), createClient: vi.fn(), migrate: vi.fn(), write: vi.fn() }));

vi.mock("@/lib/auth/cookies", () => ({
  readSession: mocks.read,
  unauthorized: () => NextResponse.json({ error: "unauthorized" }, { status: 401 }),
}));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: mocks.createClient }));
vi.mock("@/lib/auth/integrationStore", () => ({
  migrateLegacyIntegrations: mocks.migrate,
  writeSessionForCurrentUser: mocks.write,
}));

beforeEach(() => vi.clearAllMocks());

it.each([
  ["current@example.invalid", true],
  ["guest@coffeetide.dongple.kr", true],
  ["previous@example.invalid", false],
] as const)("로그인할 때 이전 세션의 소유자를 확인한다 (%s)", async (owner, keep) => {
  const user = { id: "fixture", email: "current@example.invalid" };
  mocks.createClient.mockResolvedValueOnce({
    auth: { getUser: async () => ({ data: { user } }) },
    from: () => ({ upsert: async () => ({ error: null }) }),
  });
  const createdAt = "2026-10-01T00:00:00Z";
  mocks.read.mockResolvedValueOnce({ userEmail: owner, createdAt, naverEmail: "fixture@example.invalid" });
  mocks.migrate.mockResolvedValueOnce(true);
  mocks.write.mockImplementationOnce(response => response);
  expect((await POST()).status).toBe(200);
  const saved = mocks.write.mock.calls[0][1];
  expect(saved.userEmail).toBe(user.email);
  if (keep) {
    expect(mocks.migrate).toHaveBeenCalledExactlyOnceWith(saved);
    expect(saved.createdAt).toBe(createdAt);
    expect(saved.naverEmail).toBe("fixture@example.invalid");
  } else {
    expect(mocks.migrate).not.toHaveBeenCalled();
    expect(saved.createdAt).not.toBe(createdAt);
    expect(saved).not.toHaveProperty("naverEmail");
  }
});

it("세션이 없으면 대시보드 진입을 허용하지 않는다", async () => {
  mocks.read.mockResolvedValueOnce(null);
  expect((await GET()).status).toBe(401);
});

it("게스트 세션이면 이메일 없이 게스트 여부만 알린다", async () => {
  mocks.read.mockResolvedValueOnce({ userEmail: "guest@coffeetide.dongple.kr" });
  const response = await GET();
  expect(response.status).toBe(204);
  expect(response.headers.get("X-CoffeeTide-Guest")).toBe("1");
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(await response.text()).toBe("");
});

it("기존 쿠키 세션 확인은 연동 정보나 이메일을 반환하지 않고 저장소를 변경하지 않는다", async () => {
  mocks.read.mockResolvedValueOnce({ userEmail: "user@example.invalid", createdAt: new Date().toISOString() });
  const response = await GET();
  expect(response.status).toBe(204);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(response.headers.has("X-CoffeeTide-Guest")).toBe(false);
  expect(response.headers.has("Set-Cookie")).toBe(false);
  expect(await response.text()).toBe("");
  expect(mocks.createClient).not.toHaveBeenCalled();
  expect(mocks.migrate).not.toHaveBeenCalled();
  expect(mocks.write).not.toHaveBeenCalled();
});
