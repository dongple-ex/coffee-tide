import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthExpiredError, OutlookAdapter } from "./outlook";

function json(body: object, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("OutlookAdapter", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("requests recent inbox messages inside the collect window with the bearer token", async () => {
    fetchMock.mockResolvedValue(json({ value: [] }));

    await new OutlookAdapter("access-token").fetchRecent(5, "2026-12-05T00:00:00.000Z");

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?");
    expect(String(url)).toContain("$top=5");
    expect(String(url)).toContain("$orderby=receivedDateTime desc");
    expect(String(url)).toContain(
      `$filter=${encodeURIComponent("receivedDateTime ge 2026-12-05T00:00:00.000Z")}`
    );
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer access-token");
  });

  it("maps a Graph message to the unified item shape", async () => {
    fetchMock.mockResolvedValue(
      json({
        value: [
          {
            id: "msg-1",
            subject: "견적 요청",
            body: { contentType: "html", content: "<p>견적을 <b>금요일</b>까지 부탁드립니다.</p>" },
            receivedDateTime: "2026-12-18T01:00:00Z",
            from: { emailAddress: { name: "홍길동", address: "hong@example.com" } },
            webLink: "https://outlook.office.com/mail/msg-1",
          },
          {},
        ],
      })
    );

    const [mail, empty] = await new OutlookAdapter("access-token").fetchRecent();

    expect(mail).toEqual({
      id: "msg-1",
      source: "outlook",
      title: "견적 요청",
      content: "견적을 금요일 까지 부탁드립니다.",
      created_at: "2026-12-18T01:00:00Z",
      author: { name: "홍길동", email: "hong@example.com" },
      url: "https://outlook.office.com/mail/msg-1",
      status: "pending",
    });
    expect(empty.title).toBe("(제목 없음)");
    expect(empty.author.name).toBe("알 수 없음");
  });

  it("throws AuthExpiredError on 401 so the caller can refresh once", async () => {
    fetchMock.mockResolvedValue(json({ error: { code: "InvalidAuthenticationToken" } }, 401));

    await expect(new OutlookAdapter("expired").fetchRecent()).rejects.toBeInstanceOf(
      AuthExpiredError
    );
  });

  it("surfaces other Graph failures as an error with the status", async () => {
    fetchMock.mockResolvedValue(json({ error: { code: "ErrorAccessDenied" } }, 403));

    await expect(new OutlookAdapter("token").fetchRecent()).rejects.toThrow("Graph messages 403");
  });

  it("creates a reply draft and fills in the generated text", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ id: "draft-1" }, 201))
      .mockResolvedValueOnce(json({ id: "draft-1" }));

    const draftId = await new OutlookAdapter("token").saveReplyDraft("msg-1", "답장 본문");

    expect(draftId).toBe("draft-1");
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "https://graph.microsoft.com/v1.0/me/messages/msg-1/createReply"
    );
    expect(fetchMock.mock.calls[0][1]?.method).toBe("POST");
    expect(String(fetchMock.mock.calls[1][0])).toBe(
      "https://graph.microsoft.com/v1.0/me/messages/draft-1"
    );
    expect(fetchMock.mock.calls[1][1]?.method).toBe("PATCH");
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      body: { contentType: "text", content: "답장 본문" },
    });
  });
});
