// Runs the real route handlers, session cookies, token refresh and adapter in one chain.
// Only the network boundary (Microsoft identity platform, Microsoft Graph) and the AI
// draft generator are simulated, so this is not a substitute for a real-account check.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { OAUTH_STATE_COOKIE, SESSION_COOKIE } from "@/lib/auth/cookieNames";

const jar = vi.hoisted(() => new Map<string, string>());

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: () => undefined,
  }),
}));
vi.mock("@/lib/ai/gemini", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/gemini")>()),
  generateReplyDraft: async () => ({ text: "금요일까지 견적서를 보내드리겠습니다.", generated: true }),
}));

import { GET as collectMails } from "@/app/api/mails/route";
import { POST as createReplyDraft } from "@/app/api/mails/reply-draft/route";
import { GET as finishOutlook } from "./callback/route";
import { DELETE as disconnectOutlook, GET as startOutlook } from "./route";

const ORIGIN = "http://localhost:3000";
const GRAPH = "https://graph.microsoft.com/v1.0";
// Microsoft access tokens are often larger than 2 KB, which forces the session cookie to split.
const ACCESS_1 = `access-1.${"a".repeat(2600)}`;
const ACCESS_2 = `access-2.${"b".repeat(2600)}`;

function json(body: object, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function keepCookies(res: Response) {
  for (const cookie of (res as NextResponse).cookies.getAll()) {
    if (cookie.value) {
      jar.set(cookie.name, cookie.value);
    } else {
      jar.delete(cookie.name);
    }
  }
}

function browserRequest(path: string, init?: { method?: string; body?: object }) {
  return new NextRequest(`${ORIGIN}${path}`, {
    method: init?.method,
    body: init?.body ? JSON.stringify(init.body) : undefined,
    headers: { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; ") },
  });
}

describe("Outlook connection, end to end inside the app", () => {
  const fetchMock = vi.fn<typeof fetch>();
  let firstTokenRevoked = false;

  function calls(prefix: string) {
    return fetchMock.mock.calls.filter(([input]) => String(input).startsWith(prefix));
  }

  beforeEach(() => {
    jar.clear();
    firstTokenRevoked = false;
    vi.stubEnv("NEXT_PUBLIC_MS_CLIENT_ID", "test-client-id");
    vi.stubEnv("MS_CLIENT_SECRET", "test-client-secret");
    vi.stubEnv("MS_TENANT_ID", "");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("SESSION_ENCRYPTION_SECRET", "test-session-secret");
    vi.stubEnv("MOCK_MODE", "false");

    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "https://login.microsoftonline.com/common/oauth2/v2.0/token") {
        const form = init?.body as URLSearchParams;
        if (form.get("client_secret") !== "test-client-secret") {
          return json({ error: "invalid_client" }, 401);
        }
        if (form.get("grant_type") === "authorization_code" && form.get("code") === "good-code") {
          return json({ access_token: ACCESS_1, refresh_token: "refresh-1", expires_in: 3600 });
        }
        if (
          form.get("grant_type") === "refresh_token" &&
          form.get("refresh_token") === "refresh-1"
        ) {
          return json({ access_token: ACCESS_2, refresh_token: "refresh-2", expires_in: 3600 });
        }
        return json({ error: "invalid_grant" }, 400);
      }
      if (url.startsWith(GRAPH)) {
        const bearer = new Headers(init?.headers).get("authorization");
        const accepted =
          bearer === `Bearer ${ACCESS_2}` ||
          (bearer === `Bearer ${ACCESS_1}` && !firstTokenRevoked);
        if (!accepted) return json({ error: { code: "InvalidAuthenticationToken" } }, 401);
        if (url === `${GRAPH}/me`) return json({ mail: "user@outlook.com" });
        if (url.startsWith(`${GRAPH}/me/mailFolders/inbox/messages`)) {
          return json({
            value: [
              {
                id: "msg-1",
                subject: "견적 요청",
                body: { contentType: "html", content: "<p>금요일까지 견적 부탁드립니다.</p>" },
                receivedDateTime: new Date(Date.now() - 3_600_000).toISOString(),
                from: { emailAddress: { name: "홍길동", address: "hong@example.com" } },
                webLink: "https://outlook.office.com/mail/msg-1",
              },
            ],
          });
        }
        if (url === `${GRAPH}/me/messages/msg-1/createReply`) return json({ id: "draft-1" }, 201);
        if (url === `${GRAPH}/me/messages/draft-1`) return json({ id: "draft-1" });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("connects, collects mail, survives a token refresh, saves a reply draft and disconnects", async () => {
    // 1. Start: the app sends the browser to Microsoft and remembers the state.
    const start = await startOutlook(browserRequest("/api/auth/outlook"));
    keepCookies(start);
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");
    expect(state).toBe(jar.get(OAUTH_STATE_COOKIE));

    // 2. Callback: the code is exchanged and the tokens land in the encrypted session.
    const finish = await finishOutlook(
      browserRequest(`/api/auth/outlook/callback?code=good-code&state=${state}`)
    );
    keepCookies(finish);
    expect(finish.headers.get("location")).toBe(`${ORIGIN}/`);
    expect(jar.has(OAUTH_STATE_COOKIE)).toBe(false);
    expect(jar.has(SESSION_COOKIE)).toBe(true);
    expect(jar.has(`${SESSION_COOKIE}.1`)).toBe(true);
    expect([...jar.values()].join("")).not.toContain("access-1.");

    // 3. Collection: the connected mailbox shows up in the unified feed.
    const first = await collectMails(browserRequest("/api/mails"));
    keepCookies(first);
    const firstBody = await first.json();
    expect(firstBody.connections.outlook).toBe(true);
    expect(firstBody.connections.outlookEmail).toBe("user@outlook.com");
    expect(firstBody.errors).toBeUndefined();
    expect(firstBody.mails).toHaveLength(1);
    expect(firstBody.mails[0]).toMatchObject({
      id: "msg-1",
      source: "outlook",
      title: "견적 요청",
      content: "금요일까지 견적 부탁드립니다.",
      author: { name: "홍길동", email: "hong@example.com" },
    });

    // 4. Expiry: Graph rejects the first token, the app refreshes once and keeps the new one.
    firstTokenRevoked = true;
    const second = await collectMails(browserRequest("/api/mails"));
    keepCookies(second);
    const secondBody = await second.json();
    expect(secondBody.connections.outlook).toBe(true);
    expect(secondBody.mails).toHaveLength(1);
    expect(calls("https://login.microsoftonline.com/")).toHaveLength(2);

    fetchMock.mockClear();
    const third = await collectMails(browserRequest("/api/mails"));
    keepCookies(third);
    expect((await third.json()).mails).toHaveLength(1);
    expect(calls("https://login.microsoftonline.com/")).toHaveLength(0);
    expect(new Headers(calls(GRAPH)[0][1]?.headers).get("authorization")).toBe(
      `Bearer ${ACCESS_2}`
    );

    // 5. Write-back: the generated reply is stored as a draft in the mailbox.
    fetchMock.mockClear();
    const draft = await createReplyDraft(
      browserRequest("/api/mails/reply-draft", {
        method: "POST",
        body: { id: "msg-1", source: "outlook", bodyContent: "금요일까지 견적 부탁드립니다." },
      })
    );
    expect((await draft.json()).message).toContain("Outlook 임시보관함에 넣어뒀어요");
    const [createCall, patchCall] = calls(GRAPH);
    expect(String(createCall[0])).toBe(`${GRAPH}/me/messages/msg-1/createReply`);
    expect(JSON.parse(String(patchCall[1]?.body))).toEqual({
      body: { contentType: "text", content: "금요일까지 견적서를 보내드리겠습니다." },
    });

    // 6. Disconnect: the tokens leave the session and collection stops calling Graph.
    keepCookies(await disconnectOutlook());
    fetchMock.mockClear();
    const after = await collectMails(browserRequest("/api/mails"));
    const afterBody = await after.json();
    expect(afterBody.connections.outlook).toBe(false);
    expect(afterBody.mails).toHaveLength(0);
    expect(calls(GRAPH)).toHaveLength(0);
  });

  it("asks for a reconnect when the refresh token is no longer accepted", async () => {
    const start = await startOutlook(browserRequest("/api/auth/outlook"));
    keepCookies(start);
    const state = jar.get(OAUTH_STATE_COOKIE);
    keepCookies(
      await finishOutlook(browserRequest(`/api/auth/outlook/callback?code=good-code&state=${state}`))
    );

    // The first refresh rotates refresh-1 away; revoking both tokens leaves nothing usable.
    firstTokenRevoked = true;
    keepCookies(await collectMails(browserRequest("/api/mails")));
    fetchMock.mockImplementation(async (input) =>
      String(input).startsWith(GRAPH)
        ? json({ error: { code: "InvalidAuthenticationToken" } }, 401)
        : json({ error: "invalid_grant" }, 400)
    );
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const res = await collectMails(browserRequest("/api/mails"));
    const body = await res.json();

    expect(body.errors.outlook).toBe("재연동이 필요합니다");
    expect(body.connections.outlook).toBe(false);
    expect(body.mails).toHaveLength(0);
  });
});
