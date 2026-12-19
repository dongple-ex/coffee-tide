import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import type { UnifiedData } from "@/lib/types/unified";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  fetchers: vi.fn(),
}));

vi.mock("@/lib/auth/integrationStore", () => ({
  readSessionWithIntegrations: mocks.session,
  persistRefreshedIntegration: vi.fn(),
  writeSessionForCurrentUser: vi.fn(async (res: NextResponse) => res),
}));
vi.mock("@/lib/auth/cookies", () => ({
  unauthorized: () => NextResponse.json({ error: "unauthorized" }, { status: 401 }),
}));
vi.mock("@/lib/auth/refresh", () => ({ REFRESH_WINDOW_MS: 60_000, refreshChannel: vi.fn() }));
vi.mock("@/lib/ai/gemini", () => ({
  classifyTasks: vi.fn(async (items: UnifiedData[]) => ({ items })),
}));
vi.mock("@/lib/adapters/obsidian", () => ({ ObsidianAdapter: { writeLlmDigest: vi.fn() } }));
vi.mock("@/lib/adapters/factory", () => ({
  isMockMode: () => false,
  buildFetchers: mocks.fetchers,
  connectionState: () => ({
    google: false,
    outlook: false,
    naver: true,
    kakao: true,
    notion: false,
    obsidian: false,
    local_doc: false,
    llm: false,
    naverEmail: "barista@naver.com",
    kakaoEmail: "barista@kakao.com",
  }),
}));

import { ImapAuthError } from "@/lib/adapters/imapMail";
import { GET } from "./route";

const mail = (source: "naver" | "kakao"): UnifiedData => ({
  id: `${source}-777-1`,
  source,
  title: "메일",
  content: "본문",
  created_at: new Date().toISOString(),
  author: { name: "보낸이" },
  url: "https://example.com",
  status: "pending",
});

describe("GET /api/mails — 네이버·카카오 메일 채널", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session.mockResolvedValue({ userEmail: "user@example.com", createdAt: "2026-12-19" });
  });

  it("두 메일 서비스의 메일을 함께 돌려준다", async () => {
    mocks.fetchers.mockReturnValue({
      naver: async () => [mail("naver")],
      kakao: async () => [mail("kakao")],
    });

    const json = await (await GET(new NextRequest("http://localhost:3000/api/mails"))).json();

    expect(json.mails.map((item: UnifiedData) => item.source).sort()).toEqual(["kakao", "naver"]);
    expect(json.errors).toBeUndefined();
    expect(json.connections).toMatchObject({ naver: true, kakao: true });
  });

  it("앱 비밀번호가 거절된 서비스만 미연동으로 돌리고 나머지 수집은 계속한다", async () => {
    mocks.fetchers.mockReturnValue({
      naver: async () => {
        throw new ImapAuthError("naver");
      },
      kakao: async () => [mail("kakao")],
    });

    const json = await (await GET(new NextRequest("http://localhost:3000/api/mails"))).json();

    expect(json.mails.map((item: UnifiedData) => item.source)).toEqual(["kakao"]);
    expect(json.errors.naver).toContain("앱 비밀번호");
    expect(json.connections).toMatchObject({ naver: false, kakao: true });
  });

  it("접속 오류는 연결을 유지한 채 오류 문구만 알린다", async () => {
    mocks.fetchers.mockReturnValue({
      naver: async () => [mail("naver")],
      kakao: async () => {
        throw new Error("connect ETIMEDOUT");
      },
    });

    const json = await (await GET(new NextRequest("http://localhost:3000/api/mails"))).json();

    expect(json.errors).toEqual({ kakao: "connect ETIMEDOUT" });
    expect(json.connections).toMatchObject({ naver: true, kakao: true });
  });
});
