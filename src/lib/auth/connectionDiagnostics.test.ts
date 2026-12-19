import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./integrationStore", () => ({ persistRefreshedIntegration: vi.fn() }));
vi.mock("./refresh", () => ({ REFRESH_WINDOW_MS: 60_000, refreshChannel: vi.fn() }));

import { diagnoseConnections } from "./connectionDiagnostics";
import type { SessionData } from "./session";

const INBOX_PROBE = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages";

function json(body: object, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("diagnoseConnections — Outlook", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const session: SessionData = {
    userEmail: "user@example.com",
    createdAt: "2026-12-19T00:00:00.000Z",
    outlookToken: "access",
  };

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function respond(inboxStatus: number) {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith(INBOX_PROBE)) {
        return json(inboxStatus === 200 ? { value: [] } : { error: {} }, inboxStatus);
      }
      return json({ mail: "user@outlook.com" });
    });
  }

  it("checks mail access with a real inbox request, not only the profile", async () => {
    respond(200);

    const result = await diagnoseConnections({ ...session });

    expect(fetchMock.mock.calls.some(([input]) => String(input).startsWith(INBOX_PROBE))).toBe(
      true
    );
    expect(result.answer).toContain("### Outlook\n- 상태: ✅ 정상 연결");
    expect(result.answer).toContain("- 계정: user@outlook.com");
    expect(result.answer).toContain("- 메일 읽기: ✅ 사용 가능");
    expect(result.connections.outlook).toBe(true);
    expect(result.errors?.outlook).toBeUndefined();
  });

  it("asks for a reconnect when the account is valid but mail access is refused", async () => {
    respond(403);

    const result = await diagnoseConnections({ ...session });

    expect(result.answer).toContain("- 메일 읽기: ⚠️ 권한 부족");
    expect(result.answer).not.toContain("### Outlook\n- 상태: ✅ 정상 연결");
    expect(result.errors?.outlook).toBe("Outlook 재연동이 필요합니다");
    expect(result.connections.outlook).toBe(false);
  });
});
