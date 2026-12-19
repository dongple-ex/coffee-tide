import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionData } from "../auth/session";
import { COLLECT_WINDOW_MS } from "../collectWindow";
import { buildFetchers, connectionState } from "./factory";
import { ImapMailAdapter } from "./imapMail";

vi.mock("./imapMail");

const BASE = { userEmail: "user@example.com", createdAt: "2026-12-19T00:00:00.000Z" };
const NAVER: SessionData = {
  ...BASE,
  naverEmail: "barista@naver.com",
  naverImapUser: "barista",
  naverImapPassword: "app-password",
};

describe("buildFetchers — 네이버·카카오 메일", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("MOCK_MODE", "false");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("자격정보가 있는 메일 서비스만 수집 함수를 만든다", () => {
    const fetchers = buildFetchers(NAVER);

    expect(fetchers.naver).toBeDefined();
    expect(fetchers.kakao).toBeUndefined();
    expect(ImapMailAdapter).toHaveBeenCalledWith("naver", {
      email: "barista@naver.com",
      user: "barista",
      password: "app-password",
    });
  });

  it("수집 상한(14일) 시각과 건수 상한을 어댑터에 넘긴다", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T03:00:00.000Z"));
    vi.mocked(ImapMailAdapter.prototype.fetchRecent).mockResolvedValue([]);

    await buildFetchers(NAVER, 999).naver!();

    expect(ImapMailAdapter.prototype.fetchRecent).toHaveBeenCalledWith(
      50,
      new Date(Date.parse("2026-12-19T03:00:00.000Z") - COLLECT_WINDOW_MS)
    );
  });

  it("연결 상태에 메일 주소만 싣고 비밀번호는 싣지 않는다", () => {
    const state = connectionState(NAVER);

    expect(state).toMatchObject({ naver: true, kakao: false, naverEmail: "barista@naver.com" });
    expect(JSON.stringify(state)).not.toContain("app-password");
  });

  it("샘플 연결 상태에만 mock 표시를 포함한다", () => {
    expect(connectionState(NAVER)).not.toMatchObject({ mock: true });
    vi.stubEnv("MOCK_MODE", "true");
    expect(connectionState(NAVER)).toMatchObject({ mock: true, naver: true, kakao: true });
  });

  it("Mock 모드에서는 실제 접속 없이 샘플 메일을 돌려준다", async () => {
    vi.stubEnv("MOCK_MODE", "true");

    const fetchers = buildFetchers(NAVER);
    const [naver, kakao] = await Promise.all([fetchers.naver!(), fetchers.kakao!()]);

    expect(naver.map((item) => item.id)).toEqual(["mock-naver-1"]);
    expect(kakao.map((item) => item.id)).toEqual(["mock-kakao-1"]);
    expect(ImapMailAdapter).not.toHaveBeenCalled();
  });
});
