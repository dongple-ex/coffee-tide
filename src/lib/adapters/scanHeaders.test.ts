import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GmailAdapter } from "./gmail";
import { AuthExpiredError, OutlookAdapter } from "./outlook";

const fetchMock = vi.fn<typeof fetch>();
const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const gmailMessage = (from: string) => json({
  internalDate: "1767225600000",
  payload: { headers: [{ name: "Subject", value: "Welcome to Acme" }, { name: "From", value: from }] },
});

describe("GmailAdapter.scanHeaders", () => {
  it("여러 검색에서 겹친 메일은 한 번만 읽고 본문 없이 헤더만 요청한다", async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/messages?")) {
        return json({ messages: [{ id: "a" }, { id: "b" }] });
      }
      return gmailMessage(url.includes("/a?") ? '"Acme" <no-reply@acme.com>' : "plain@acme.com");
    });

    const scan = await new GmailAdapter("token").scanHeaders(["q1", "q2"], 10, 5_000);

    expect(scan.truncated).toBe(false);
    expect(scan.headers.map((header) => [header.fromName, header.fromEmail])).toEqual([["Acme", "no-reply@acme.com"], ["", "plain@acme.com"]]);
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls).toHaveLength(4);
    expect(urls.some((url) => url.includes("labelIds"))).toBe(false);
    expect(urls.filter((url) => /messages\/[ab]\?/.test(url)).every((url) => url.includes("format=metadata"))).toBe(true);
  });

  it("다음 페이지가 남거나 일부 메일을 읽지 못하면 일부만 확인했다고 알린다", async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/messages?")) {
        return json({ messages: [{ id: "a" }, { id: "b" }], nextPageToken: url.includes("q=more") ? "next" : undefined });
      }
      return url.includes("/a?") || url.includes("more") ? gmailMessage("hi@acme.com") : json({}, 500);
    });

    expect((await new GmailAdapter("token").scanHeaders(["more"], 10, 5_000)).truncated).toBe(true);
    const partial = await new GmailAdapter("token").scanHeaders(["q"], 10, 5_000);
    expect(partial).toMatchObject({ truncated: true, headers: [{ fromEmail: "hi@acme.com" }] });
  });

  it("검색 결과를 다음 페이지까지 읽고 두 검색의 메일을 번갈아 확인한다", async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (!url.pathname.endsWith("/messages")) {
        return gmailMessage("hi@acme.com");
      }
      const query = url.searchParams.get("q");
      const page = url.searchParams.get("pageToken") ?? "1";
      return json({ messages: [{ id: `${query}${page}` }], nextPageToken: page === "1" ? "2" : undefined });
    });

    const scan = await new GmailAdapter("token").scanHeaders(["w", "p"], 10, 5_000);

    expect(scan.truncated).toBe(false);
    expect(scan.headers.map((header) => header.url.split("/").at(-1))).toEqual(["w1", "p1", "w2", "p2"]);
  });

  it("호출 한도에 걸리면 기다린 뒤 다시 요청한다", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(json({}, 429)).mockResolvedValueOnce(json({ messages: [] }));
    const scan = new GmailAdapter("token").scanHeaders(["q"], 10, 5_000);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(scan).resolves.toEqual({ headers: [], truncated: false });
  });

  it.each([[401, {}], [403, { error: { status: "PERMISSION_DENIED", message: "Request had insufficient authentication scopes." } }]])(
    "%i 응답은 재연동 오류로 돌린다",
    async (status, body) => {
      fetchMock.mockResolvedValue(json(body, status));
      await expect(new GmailAdapter("token").scanHeaders(["q"], 10, 5_000)).rejects.toBeInstanceOf(AuthExpiredError);
    }
  );
});

describe("OutlookAdapter.scanHeaders", () => {
  const message = (subject: string, parentFolderId: string) => ({
    subject, parentFolderId, receivedDateTime: "2026-01-01T00:00:00Z", webLink: "https://outlook.live.com/1",
    from: { emailAddress: { name: "Acme", address: "hi@acme.com" } },
  });
  const respond = (nextLink: string) => async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    const folder = url.match(/mailFolders\/(\w+)\?/)?.[1];
    if (folder) {
      return folder === "drafts" ? json({}, 404) : json({ id: folder });
    }
    return url.includes("skip")
      ? json({ value: [message("둘째", "archive")] })
      : json({ value: [message("첫째", "inbox"), message("스팸", "junkemail"), message("보낸 메일", "sentitems")], "@odata.nextLink": nextLink });
  };

  it("다음 페이지까지 읽고 스팸·보낸 메일은 빼며 본문을 요청하지 않는다", async () => {
    fetchMock.mockImplementation(respond("https://graph.microsoft.com/v1.0/me/messages?$skip=3"));
    const scan = await new OutlookAdapter("token").scanHeaders(100, 5_000);
    expect(scan.truncated).toBe(false);
    expect(scan.headers.map((header) => header.subject)).toEqual(["첫째", "둘째"]);
    expect(fetchMock.mock.calls.some(([url]) => /select=[^&]*body/i.test(String(url)))).toBe(false);
  });

  it("상한에 닿으면 멈추고 다른 호스트의 다음 페이지에는 토큰을 보내지 않는다", async () => {
    fetchMock.mockImplementation(respond("https://graph.microsoft.com/v1.0/me/messages?$skip=3"));
    expect((await new OutlookAdapter("token").scanHeaders(3, 5_000)).truncated).toBe(true);
    fetchMock.mockImplementation(respond("https://evil.example/skip"));
    await expect(new OutlookAdapter("token").scanHeaders(100, 5_000)).rejects.toThrow("host mismatch");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("evil.example"))).toBe(false);
  });
});
