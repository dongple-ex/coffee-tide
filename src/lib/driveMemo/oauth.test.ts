import { createHash, randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as callback } from "@/app/api/auth/google/callback/route";
import { GET as googleSignIn } from "@/app/api/auth/google/signin/route";
import { POST as connect } from "@/app/api/drive-memo/connect/route";
import { GET as status } from "@/app/api/drive-memo/status/route";
import { GET as read, PUT as save } from "@/app/api/drive-memo/route";
import { OAUTH_STATE_COOKIE } from "@/lib/auth/cookieNames";
import { endMemoSession, getGrant, memoContext } from "./context";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  readSession: vi.fn(),
  storeIntegration: vi.fn(),
  writeSession: vi.fn((response: Response) => response),
}));
vi.mock("@/lib/auth/apiGuard", () => ({ requireSignedInUser: mocks.auth }));
vi.mock("@/lib/auth/cookies", () => ({ readSession: mocks.readSession }));
vi.mock("@/lib/auth/integrationStore", () => ({
  storeIntegrationForCurrentUser: mocks.storeIntegration,
  writeSessionForCurrentUser: mocks.writeSession,
}));

const records = new Map<string, { value: string; expires: number }>();
vi.mock("@upstash/redis", () => ({
  Redis: class {
    set(key: string, value: string, options: { ex: number; nx?: boolean }) {
      if (options.nx && this.get(key)) { return null; }
      records.set(key, { value, expires: Date.now() + options.ex * 1000 });
      return "OK";
    }
    get(key: string) {
      const record = records.get(key);
      return record && record.expires > Date.now() ? record.value : null;
    }
    getdel(key: string) {
      const value = this.get(key);
      records.delete(key);
      return value;
    }
    del(key: string) {
      return Number(records.delete(key));
    }
  },
}));

const origin = "http://localhost:3000";
const callbackUrl = origin + "/api/auth/google/callback";
const driveFile = "https://www.googleapis.com/auth/drive.file";
const scopes = "openid " + driveFile;
const signing = generateKeyPair("RS256");
const client = randomUUID();
const user = randomUUID();
const subject = randomUUID();
const session = randomUUID();
const code = randomUUID();
const access = randomUUID();
const http = vi.fn<typeof fetch>();

function login(id: string, sid: string, claimId = id, googleSubject = subject) {
  mocks.auth.mockResolvedValue({
    ok: true,
    user: { id, identities: [{ provider: "google", identity_data: { sub: googleSubject } }] },
    supabase: { auth: { getClaims: async () => ({ data: { claims: { sub: claimId, session_id: sid } } }) } },
  });
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_GOOGLE_CLIENT_ID", client);
  vi.stubEnv("GOOGLE_CLIENT_SECRET", randomUUID());
  vi.stubEnv("DRIVE_MEMO_PILOT_USER_IDS", user);
  vi.stubEnv("INTEGRATION_ENCRYPTION_SECRET", randomUUID());
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://redis.invalid");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", randomUUID());
  vi.stubGlobal("fetch", http);
  login(user, session);
});

afterEach(() => {
  records.clear();
  vi.resetAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function start(from = origin) {
  return connect(new NextRequest(origin + "/api/drive-memo/connect", { method: "POST", headers: { origin: from } }));
}

async function authorize() {
  const res = await start();
  expect(res.status).toBe(303);
  const url = new URL(res.headers.get("location")!);
  expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  const params = url.searchParams;
  const state = params.get("state")!;
  const claims: JWTPayload = {
    iss: "https://accounts.google.com", aud: client, sub: subject, nonce: params.get("nonce"),
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600,
  };
  const response = { scope: scopes, access_token: access, expires_in: 3600 };
  const info = { sub: subject };
  const token = vi.fn(async () => {
    const jwt = await new SignJWT(claims).setProtectedHeader({ alg: "RS256" }).sign((await signing).privateKey);
    return Response.json({ ...response, id_token: jwt });
  });
  const userInfo = vi.fn(() => Response.json(info));
  http.mockImplementation(async (url) => {
    switch (String(url)) {
      case "https://oauth2.googleapis.com/token": return token();
      case "https://www.googleapis.com/oauth2/v3/certs":
        return Response.json({ keys: [await exportJWK((await signing).publicKey)] });
      case "https://openidconnect.googleapis.com/v1/userinfo": return userInfo();
      default: throw new Error("Unexpected HTTP endpoint");
    }
  });
  const finish = (query: Record<string, string> = { code }) => {
    const req = new NextRequest(callbackUrl + "?" + new URLSearchParams({ state, ...query }));
    req.cookies.set(OAUTH_STATE_COOKIE, randomUUID());
    return callback(req);
  };
  return { params, finish, claims, response, info, token, userInfo };
}

function expectMemoRedirect(res: Response, error?: string) {
  expect(res.status).toBe(303);
  expect(res.headers.get("location")).toBe(origin + "/drive-memo" + (error ? "?error=" + error : ""));
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  expect(res.headers.has("set-cookie")).toBe(false);
  expect(mocks.readSession).not.toHaveBeenCalled();
  expect(mocks.storeIntegration).not.toHaveBeenCalled();
  expect(mocks.writeSession).not.toHaveBeenCalled();
}

describe("개인 Drive 동의", () => {
  it("openid와 drive.file만 요청하고 PKCE와 일회용 state를 검증한 세션에만 권한을 저장한다", async () => {
    const { params, finish, token, userInfo } = await authorize();
    expect(Object.fromEntries(params)).toMatchObject({
      client_id: client, redirect_uri: callbackUrl, response_type: "code", scope: scopes,
      include_granted_scopes: "false", access_type: "online", code_challenge_method: "S256",
      login_hint: subject, prompt: "consent",
    });
    expect(params.get("state")).toMatch(/^memo\.[\w-]{43}$/);
    expect(params.get("nonce")).toMatch(/^[\w-]{43}$/);
    expect(params.has("code_verifier")).toBe(false);
    expectMemoRedirect(await finish());
    expectMemoRedirect(await finish(), "expired");
    expect(token).toHaveBeenCalledTimes(1);
    expect(userInfo).toHaveBeenCalledTimes(1);
    const form = http.mock.calls[0][1]?.body as URLSearchParams;
    expect(form.get("code")).toBe(code);
    expect(form.get("redirect_uri")).toBe(callbackUrl);
    expect(createHash("sha256").update(form.get("code_verifier")!).digest("base64url")).toBe(params.get("code_challenge"));
    expect(new Headers(http.mock.calls.at(-1)![1]?.headers).get("authorization")).toBe("Bearer " + access);
    expect((await getGrant(await memoContext()))?.token).toBe(access);
    expect([...records.values()].some(entry => entry.value.includes(access))).toBe(false);
    login(user, randomUUID());
    expect(await getGrant(await memoContext())).toBeNull();
  });

  it("다른 사이트, 비시범 계정, 세션 UUID 불일치와 게스트를 동의 요청 전에 거부한다", async () => {
    expectMemoRedirect(await start("https://other.invalid"), "denied");
    login(randomUUID(), session);
    expectMemoRedirect(await start(), "disabled");
    login(user, session, randomUUID());
    expectMemoRedirect(await start(), "auth");
    mocks.auth.mockResolvedValue({ ok: false });
    expectMemoRedirect(await start(), "auth");
    expect(records.size).toBe(0);
    expect(http).not.toHaveBeenCalled();
  });

  it("세션과 Google 주체 교체, 만료, 조작된 state를 토큰 교환 전에 차단한다", async () => {
    const { finish } = await authorize();
    mocks.auth.mockResolvedValueOnce({ ok: false });
    expectMemoRedirect(await finish(), "auth");
    const secondUser = randomUUID();
    vi.stubEnv("DRIVE_MEMO_PILOT_USER_IDS", [user, secondUser].join(","));
    login(secondUser, session);
    expectMemoRedirect(await finish(), "expired");
    login(user, randomUUID());
    expectMemoRedirect(await finish(), "expired");
    login(user, session, user, randomUUID());
    expectMemoRedirect(await finish(), "expired");
    login(user, session);
    expectMemoRedirect(await finish({ state: "memo." + randomUUID(), code }), "expired");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 301000);
    expectMemoRedirect(await finish(), "expired");
    expect(http).not.toHaveBeenCalled();
  });

  it("동의를 거절하면 state만 소비하고 재전송으로 권한을 얻지 못한다", async () => {
    const { finish } = await authorize();
    expectMemoRedirect(await finish({ error: "access_denied" }), "denied");
    expectMemoRedirect(await finish(), "expired");
    expect(records.size).toBe(0);
    expect(http).not.toHaveBeenCalled();
  });

  it("재연결 실패와 콜백 재전송이 기존 연결을 바꾸지 않는다", async () => {
    const first = await authorize();
    expectMemoRedirect(await first.finish());
    const ctx = await memoContext();
    const grant = await getGrant(ctx);
    expect(grant).not.toBeNull();
    const second = await authorize();
    expect(second.params.get("state")).not.toBe(first.params.get("state"));
    expect(second.params.get("nonce")).not.toBe(first.params.get("nonce"));
    expect(second.params.get("code_challenge")).not.toBe(first.params.get("code_challenge"));
    second.info.sub = randomUUID();
    expectMemoRedirect(await second.finish(), "account");
    expectMemoRedirect(await second.finish(), "expired");
    expect(await getGrant(ctx)).toEqual(grant);
  });

  it.each(["", "openid", driveFile, scopes + " https://www.googleapis.com/auth/drive.metadata.readonly"])(
    "실제 발급 범위가 다르면 중단한다 [%s]", async scope => {
      const { finish, response, userInfo } = await authorize();
      response.scope = scope;
      expectMemoRedirect(await finish(), "scope");
      expect(userInfo).not.toHaveBeenCalled();
      expect(records.size).toBe(0);
    }
  );

  it.each([
    ["nonce", randomUUID(), "account"], ["sub", randomUUID(), "account"],
    ["azp", randomUUID(), "account"], ["aud", [client, randomUUID()], "account"],
    ["iss", "https://other.invalid", "unavailable"], ["aud", randomUUID(), "unavailable"],
    ["exp", 1, "unavailable"], ["iat", 1, "unavailable"],
  ] as const)("ID 토큰의 %s 검증 실패를 차단한다", async (key, value, error) => {
    const { finish, claims, userInfo } = await authorize();
    Object.assign(claims, { [key]: value });
    expectMemoRedirect(await finish(), error);
    expect(userInfo).not.toHaveBeenCalled();
    expect(records.size).toBe(0);
  });

  it("다른 키로 서명한 토큰을 거부한다", async () => {
    const { finish, claims, token, userInfo } = await authorize();
    const { privateKey } = await generateKeyPair("RS256");
    const jwt = await new SignJWT(claims).setProtectedHeader({ alg: "RS256" }).sign(privateKey);
    token.mockResolvedValueOnce(Response.json({ scope: scopes, access_token: access, expires_in: 3600, id_token: jwt }));
    expectMemoRedirect(await finish(), "unavailable");
    expect(userInfo).not.toHaveBeenCalled();
    expect(records.size).toBe(0);
  });

  it("동일한 액세스 토큰의 UserInfo 주체까지 일치해야 한다", async () => {
    const { finish, info, userInfo } = await authorize();
    info.sub = randomUUID();
    expectMemoRedirect(await finish(), "account");
    expect(userInfo).toHaveBeenCalledTimes(1);
    expect(records.size).toBe(0);
  });

  it("토큰 교환 실패 시 이전 state를 재사용하거나 인증 정보를 저장하지 않는다", async () => {
    const { finish, token } = await authorize();
    token.mockResolvedValueOnce(new Response(null, { status: 400 }));
    expectMemoRedirect(await finish(), "expired");
    expectMemoRedirect(await finish(), "expired");
    expect(token).toHaveBeenCalledTimes(1);
    expect(records.size).toBe(0);
  });
});

const statusRequest = (suffix = "") => new NextRequest(origin + "/api/drive-memo/status" + suffix);

it("세션을 닫으면 저장 권한이 사라지고 같은 계정의 초안 확인용 식별값은 유지된다", async () => {
  const { finish } = await authorize();
  expectMemoRedirect(await finish());
  const before = await (await status(statusRequest())).json();
  expect(before.connected).toBe(true);
  await endMemoSession();
  expect(await (await status(statusRequest())).json()).toEqual({ enabled: true, connected: false, owner: before.owner });
  expect(await (await read()).json()).toEqual({ connected: false });
});

it("본인 등록값은 단독으로 권한을 주지 않으며 시범 계정과 Google 주체가 모두 일치해야 한다", async () => {
  vi.stubEnv("DRIVE_MEMO_PILOT_USER_IDS", "");
  const receipt = await status(statusRequest("?registration=1"));
  expect(receipt.headers.get("cache-control")).toContain("no-store");
  const { registration } = await receipt.json();
  expect(registration).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(registration).not.toContain(user);
  expect(await (await status(statusRequest())).json()).toEqual({ enabled: false, error: "disabled" });
  expect((await read()).status).toBe(403);
  vi.stubEnv("DRIVE_MEMO_PILOT_USER_IDS", registration);
  expect(await (await status(statusRequest())).json()).toMatchObject({ enabled: true, connected: false });
  expect(await (await read()).json()).toEqual({ connected: false });
  login(user, randomUUID(), user, randomUUID());
  expect((await read()).status).toBe(403);
  login(randomUUID(), randomUUID());
  expect((await read()).status).toBe(403);
  const result = await save(new NextRequest(origin + "/api/drive-memo", {
    method: "PUT",
    headers: { Origin: origin, "Content-Type": "application/json", "X-CoffeeTide-Memo": "1" },
    body: JSON.stringify({ text: "접근 차단", registration }),
  }));
  expect(result.status).toBe(403);
  expect(await result.json()).toEqual({ error: "disabled" });
  mocks.auth.mockResolvedValue({ ok: false });
  expect((await status(statusRequest("?registration=1"))).status).toBe(401);
  expect(http).not.toHaveBeenCalled();
});

it("저장은 동일 출처에서 전용 헤더가 있는 JSON만 받는다", async () => {
  const send = (from: string, marker: string, mime: string) => save(new NextRequest(origin + "/api/drive-memo", {
    method: "PUT", headers: { Origin: from, "Content-Type": mime, "X-CoffeeTide-Memo": marker }, body: "{}",
  }));
  expect((await send("https://other.invalid", "1", "application/json")).status).toBe(403);
  expect((await send(origin, "", "application/json")).status).toBe(400);
  expect((await send(origin, "1", "text/plain")).status).toBe(400);
  expect(http).not.toHaveBeenCalled();
});

it("기존 Google 연동은 기존 state 쿠키와 저장 경로를 유지한다", async () => {
  const res = await googleSignIn(new NextRequest(origin + "/api/auth/google/signin"));
  const params = new URL(res.headers.get("location")!).searchParams;
  const state = params.get("state")!;
  expect(state).toMatch(/^[a-f0-9]{32}$/);
  expect(res.cookies.get(OAUTH_STATE_COOKIE)?.value).toBe(state);
  expect(params.get("scope")).toContain("drive.metadata.readonly");
  expect(params.get("access_type")).toBe("offline");
  const req = new NextRequest(callbackUrl + "?" + new URLSearchParams({ code, state }));
  expect((await callback(req)).headers.get("location")).toBe(origin + "/?error=google_auth");
  expect(http).not.toHaveBeenCalled();
  req.cookies.set(OAUTH_STATE_COOKIE, state);
  mocks.readSession.mockResolvedValue({ userEmail: randomUUID() + "@example.invalid" });
  mocks.storeIntegration.mockResolvedValue(true);
  http.mockResolvedValueOnce(Response.json({ access_token: access, expires_in: 3600 }));
  const result = await callback(req);
  expect(result.headers.get("location")).toBe(origin + "/");
  expect(mocks.storeIntegration).toHaveBeenCalledWith("google", expect.objectContaining({ googleToken: access }));
  expect(mocks.writeSession).toHaveBeenCalledTimes(1);
  expect(mocks.auth).not.toHaveBeenCalled();
  expect(records.size).toBe(0);
});
