import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withoutImapMailCredentials } from "@/lib/mail/imapMailSession";
import { clearSession, readSession, writeSession } from "./cookies";
import { setImapConnection } from "./imapCookies";
import { decryptSession, encryptSession, SESSION_COOKIE, SESSION_MAX_AGE_SEC } from "./session";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => jar }));

const jar = new NextRequest("https://example.org/").cookies;
const guest = { userEmail: "guest@example.org", createdAt: new Date().toISOString() };
const naver = {
  naverEmail: "reader@naver.com",
  naverImapUser: "reader",
  naverImapPassword: randomUUID(),
};

function apply(response: NextResponse) {
  for (const cookie of response.cookies.getAll()) {
    if (cookie.maxAge === 0 || Number(cookie.expires) === 0) {
      jar.delete(cookie.name);
    } else {
      jar.set(cookie.name, cookie.value);
    }
  }
}

describe("IMAP 쿠키", () => {
  beforeEach(() => {
    jar.clear();
    vi.stubEnv("SESSION_ENCRYPTION_SECRET", randomUUID());
    vi.stubEnv("INTEGRATION_ENCRYPTION_SECRET", randomUUID());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("기존 암호화 세션의 IMAP 정보는 다음 갱신부터 별도 쿠키에 보존한다", async () => {
    const original = { ...guest, ...naver };
    jar.set(SESSION_COOKIE, encryptSession(original));
    const session = await readSession();
    expect(session).toMatchObject(original);

    apply(writeSession(new NextResponse(), session!));
    expect(decryptSession(jar.get(SESSION_COOKIE)!.value)).toEqual(guest);
    expect(await readSession()).toMatchObject(original);
  });

  it("이전 수집 응답은 교체한 계정을 되돌리지 않고 OAuth 회전과 다른 서비스의 연장은 보존한다", async () => {
    const kakao = {
      kakaoEmail: "second@kakao.com",
      kakaoImapUser: "second",
      kakaoImapPassword: randomUUID(),
    };
    jar.set(SESSION_COOKIE, encryptSession({ ...guest, ...kakao }));
    const first = { ...(await readSession())!, ...naver };
    const connected = setImapConnection(writeSession(new NextResponse(), first), first, "naver", "connect");
    const version = connected.cookies.get("ct_imap_naver.version")!;
    expect(version.httpOnly).toBe(true);
    expect(version.maxAge).toBeGreaterThan(SESSION_MAX_AGE_SEC);
    apply(connected);

    const prior = (await readSession())!;
    const rotation = { outlookRefreshToken: randomUUID(), outlookToken: randomUUID().repeat(90) };
    const delayed = writeSession(new NextResponse(), { ...prior, ...rotation });
    expect(delayed.cookies.has("ct_imap_naver.version")).toBe(false);
    expect(delayed.cookies.get(`ct_imap_naver.${version.value}`)).toMatchObject({
      maxAge: SESSION_MAX_AGE_SEC, httpOnly: true,
    });
    expect(delayed.cookies.get(`${SESSION_COOKIE}.1`)?.value).toBeTruthy();

    const next = { ...prior, naverImapPassword: randomUUID() };
    apply(setImapConnection(writeSession(new NextResponse(), next), next, "naver", "connect"));
    expect(jar.has(`ct_imap_naver.${version.value}`)).toBe(false);
    apply(delayed);
    expect(await readSession()).toMatchObject({ ...kakao, ...rotation, naverImapPassword: next.naverImapPassword });
  });

  it.each([{ userEmail: "other@example.org" }, { createdAt: "2026-01-01T00:00:00Z" }])(
    "기존 자격정보를 다른 세션에 복원하지 않는다 %o",
    async (change) => {
      const first = { ...guest, ...naver };
      apply(setImapConnection(writeSession(new NextResponse(), first), first, "naver", "connect"));
      jar.set(SESSION_COOKIE, encryptSession({ ...guest, ...change }));
      expect(await readSession()).toEqual({ ...guest, ...change });
    }
  );

  it("서버로 이전한 자격정보는 쿠키 갱신 시 제거한다", async () => {
    const first = { ...guest, ...naver };
    apply(setImapConnection(writeSession(new NextResponse(), first), first, "naver", "connect"));
    const cookie = `ct_imap_naver.${jar.get("ct_imap_naver.version")!.value}`;
    const current = (await readSession())!;
    expect(current.naverEmail).toBe(naver.naverEmail);
    apply(writeSession(new NextResponse(), withoutImapMailCredentials(current, "naver")));
    expect(jar.has(cookie)).toBe(false);
    expect(await readSession()).toEqual(guest);
  });

  it.each(["disconnect", "stored"] as const)("연결 변경(%s) 후 이전 세대의 암호문을 복원하지 않는다", async (action) => {
    const first = { ...guest, ...naver };
    apply(setImapConnection(writeSession(new NextResponse(), first), first, "naver", "connect"));
    const session = (await readSession())!;
    const oldCookie = jar.get(`ct_imap_naver.${jar.get("ct_imap_naver.version")!.value}`)!;
    const delayed = writeSession(new NextResponse(), session);
    const updated = writeSession(new NextResponse(), withoutImapMailCredentials(session, "naver"));
    apply(setImapConnection(updated, session, "naver", action));
    apply(delayed);
    expect(await readSession()).toEqual(guest);
    jar.set(`ct_imap_naver.${jar.get("ct_imap_naver.version")!.value}`, oldCookie.value);
    expect(await readSession()).toEqual(guest);
  });

  it("로그아웃 시 현재와 과거의 IMAP 쿠키만 세션과 함께 지운다", async () => {
    const first = { ...guest, ...naver };
    apply(setImapConnection(writeSession(new NextResponse(), first), first, "naver", "connect"));
    jar.set("ct_imap_naver.legacy", randomUUID());
    jar.set("preference", "dark");
    apply(await clearSession(new NextResponse()));
    expect(jar.getAll()).toEqual([{ name: "preference", value: "dark" }]);
    expect(await readSession()).toBeNull();
  });
});
