import { createHash, randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as callback } from "@/app/api/auth/google/callback/route";
import { GET as googleSignIn } from "@/app/api/auth/google/signin/route";
import { POST as connect } from "@/app/api/drive-memo/connect/route";
import { POST as disconnect } from "@/app/api/drive-memo/disconnect/route";
import { POST as draftKey } from "@/app/api/drive-memo/draft-key/route";
import { POST as personalize } from "@/app/api/drive-memo/personalization/route";
import { GET as status } from "@/app/api/drive-memo/status/route";
import { GET as read, PUT as save } from "@/app/api/drive-memo/route";
import { OAUTH_STATE_COOKIE } from "@/lib/auth/cookieNames";
import { decryptIntegrationCredentials, encryptIntegrationCredentials } from "@/lib/auth/integrationCrypto";
import { endMemoSession, getGrant, grantKey, memoContext, memoKey } from "./context";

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
    set(key: string, value: string, options?: { ex: number; nx?: boolean }) {
      if (options?.nx && this.get(key)) { return null; }
      records.set(key, { value, expires: options ? Date.now() + options.ex * 1000 : Infinity });
      return "OK";
    }
    get(key: string) {
      const record = records.get(key);
      return record && record.expires > Date.now() ? record.value : null;
    }
    getex(key: string, options: { ex: number }) {
      const value = this.get(key);
      if (value) { this.set(key, value, options); }
      return value;
    }
    getdel(key: string) {
      const value = this.get(key);
      records.delete(key);
      return value;
    }
    eval(_script: string, keys: string[], args: string[]) {
      const [first, second, grant, generation, epoch] = keys;
      if (first.includes(":{identity}:account:") && second.includes(":{identity}:subject:")) {
        if ((this.get(generation) ?? "") !== args[2]) { return 0; }
        if (epoch ? (this.get(epoch) ?? "") !== args[3] : this.get(grant) !== args[1]) { return 0; }
        if ([first, second].some(key => this.get(key) && this.get(key) !== args[0])) { return -1; }
        this.set(first, args[0]);
        this.set(second, args[0]);
        if (epoch) {
          if (args[4] !== args[2]) { this.set(generation, args[4]); }
          this.set(epoch, args[5], { ex: 900 });
          this.set(grant, args[1], { ex: Number(args[6]) });
        }
        return 1;
      }
      if (first.includes(":epoch:") && second.includes(":grant:")) {
        this.set(first, args[0], { ex: 900 });
        records.delete(second);
        return 1;
      }
      if (!first.endsWith(":generation")) { throw new Error("Unexpected Redis script"); }
      if ((this.get(first) ?? "") !== args[0]) { return 0; }
      if (!second.includes(":grant:")) { throw new Error("Unexpected Redis key"); }
      if (this.get(second) !== args[1]) { return 0; }
      this.set(first, args[2]);
      records.delete(second);
      return 1;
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

async function authorize(section?: string) {
  const res = section ? await connect(new NextRequest(origin + "/api/drive-memo/connect", {
    method: "POST", headers: { origin }, body: new URLSearchParams({ section }),
  })) : await start();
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
const currentStatus = async () => (await status(statusRequest())).json();
const pause = (body: unknown, from = origin, marker = "1", mime = "application/json") =>
  disconnect(new NextRequest(origin + "/api/drive-memo/disconnect", {
    method: "POST", headers: { Origin: from, "Content-Type": mime, "X-CoffeeTide-Memo": marker },
    body: JSON.stringify(body),
  }));

async function holdExchange({ token, finish }: Awaited<ReturnType<typeof authorize>>) {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const exchange = token.getMockImplementation()!;
  token.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return exchange();
  });
  const late = finish();
  await started.promise;
  return { late, release: release.resolve };
}

describe("개인 메모 연결 격리", () => {
  it("인증 상태에 기록한 프로필 화면으로만 동의와 취소 후 복귀한다", async () => {
    const denied = await (await authorize("profile")).finish({ error: "access_denied" });
    expect(denied.headers.get("location")).toBe(origin + "/drive-memo/profile?error=denied");
    const ok = await (await authorize("profile")).finish();
    expect(ok.headers.get("location")).toBe(origin + "/drive-memo/profile");
  });

  it("배포 전에 시작한 프로필 동의의 복귀 화면도 유지한다", async () => {
    const { params, finish } = await authorize("profile");
    const ctx = await memoContext();
    const entry = records.get(memoKey(ctx, `flow:${ctx.session}:${params.get("state")}`))!;
    const flow = decryptIntegrationCredentials<Record<string, unknown>>(entry.value)!;
    delete flow.section;
    entry.value = encryptIntegrationCredentials({ ...flow, profile: true });
    expect((await finish()).headers.get("location")).toBe(origin + "/drive-memo/profile");
  });

  it("AI 기억의 Drive 동의는 권한을 넓히지 않고 저장한 복귀 경로만 사용한다", async () => {
    const denied = await (await authorize("memory")).finish({ error: "access_denied", section: "profile" });
    expect(denied.headers.get("location")).toBe(origin + "/drive-memo/memory?error=denied");
    expect(http).not.toHaveBeenCalled();
    const { params, finish } = await authorize("memory");
    expect(params.get("scope")).toBe(scopes);
    expect(params.has("section")).toBe(false);
    const ok = await finish({ code, section: "profile", next: "//other.invalid" });
    expect(ok.headers.get("location")).toBe(origin + "/drive-memo/memory");
    expect(ok.headers.has("set-cookie")).toBe(false);
    expectMemoRedirect(await finish(), "expired");
    expectMemoRedirect(await (await authorize()).finish({ code, section: "memory" }));
  });

  it("AI 기억의 연결 요청자가 다른 계정이면 Google로 이동하지 않는다", async () => {
    const req = new NextRequest(origin + "/api/drive-memo/connect", {
      method: "POST", headers: { origin }, body: new URLSearchParams({ section: "memory", owner: randomUUID() }),
    });
    expect((await connect(req)).headers.get("location")).toBe(origin + "/drive-memo/memory?error=account");
    expect(records.size).toBe(0);
    expect(http).not.toHaveBeenCalled();
  });

  it("허용되지 않거나 중복된 복귀 화면이면 인증을 시작하지 않는다", async () => {
    for (const body of [new URLSearchParams({ section: "//other.invalid" }),
      new URLSearchParams("section=memory&section=profile")]) {
      const req = new NextRequest(origin + "/api/drive-memo/connect", { method: "POST", headers: { origin }, body });
      expectMemoRedirect(await connect(req), "invalid");
    }
    expect(records.size).toBe(0);
  });

  it("기기 복구는 소유자와 현재 연결을 검사하고 같은 계정의 같은 종류에서만 재개한다", async () => {
    const request = (owner: string, connection: string, kind: string, from = origin) =>
      draftKey(new NextRequest(origin + "/api/drive-memo/draft-key", {
        method: "POST", headers: { origin: from, "Content-Type": "application/json", "X-CoffeeTide-Memo": "1" },
        body: JSON.stringify({ owner, connection, kind }),
      }));
    expectMemoRedirect(await (await authorize()).finish());
    const { owner, connection } = await currentStatus();
    const memo = await request(owner, connection, "memo");
    expect(memo.status).toBe(200);
    expect(memo.headers.get("cache-control")).toContain("no-store");
    const { secret } = await memo.json();
    expect(typeof secret).toBe("string");
    expect((await (await request(owner, connection, "profile")).json()).secret === secret).toBe(false);
    for (const response of [
      await request(owner, connection, "memo", "https://other.invalid"),
      await request(randomUUID(), connection, "memo"),
      await request(owner, randomUUID(), "memo"),
      await request(owner, connection, "memory"),
      await request(owner, connection, "other"),
    ]) {
      expect(response.ok).toBe(false);
      expect("secret" in await response.json()).toBe(false);
    }
    await pause({ owner, connection });
    expect((await request(owner, connection, "memo")).status).toBe(401);
    expectMemoRedirect(await (await authorize()).finish());
    const fresh = await currentStatus();
    expect((await request(owner, connection, "memo")).status).toBe(401);
    expect((await (await request(owner, fresh.connection, "memo")).json()).secret === secret).toBe(true);
  });
  it("현재 로그인한 사용자가 아닌 다른 계정의 초안에서 보낸 연결 폼을 거부한다", async () => {
    const req = new NextRequest(origin + "/api/drive-memo/connect", {
      method: "POST", headers: { origin }, body: new URLSearchParams({ owner: randomUUID() }),
    });
    expectMemoRedirect(await connect(req), "account");
    expect(records.size).toBe(0);
    expect(http).not.toHaveBeenCalled();
  });

  it("본인의 폼만 Google 동의로 보내며 기존 빈 폼도 허용한다", async () => {
    const { owner } = await currentStatus();
    for (const body of [new URLSearchParams({ owner }), new URLSearchParams()]) {
      const result = await connect(new NextRequest(origin + "/api/drive-memo/connect", {
        method: "POST", headers: { origin }, body,
      }));
      expect(new URL(result.headers.get("location")!).hostname).toBe("accounts.google.com");
    }
    const duplicate = new URLSearchParams({ owner });
    duplicate.append("owner", randomUUID());
    expectMemoRedirect(await connect(new NextRequest(origin + "/api/drive-memo/connect", {
      method: "POST", headers: { origin }, body: duplicate,
    })), "account");
  });

  it("같은 Google 주체에 둘 이상의 사용자 UUID를 연결하지 않는다", async () => {
    const secondUser = randomUUID();
    vi.stubEnv("DRIVE_MEMO_PILOT_USER_IDS", [user, secondUser].join(","));
    const first = await authorize();
    expectMemoRedirect(await first.finish());
    const ctx = await memoContext();
    const grant = await getGrant(ctx);
    login(secondUser, randomUUID());
    const second = await authorize();
    expectMemoRedirect(await second.finish(), "account");
    expect(await getGrant(await memoContext())).toBeNull();
    expect(await getGrant(ctx)).toEqual(grant);
  });

  it("같은 사용자 UUID에 다른 Google 주체를 연결하지 않는다", async () => {
    const first = await authorize();
    expectMemoRedirect(await first.finish());
    const other = randomUUID();
    login(user, randomUUID(), user, other);
    const second = await authorize();
    second.claims.sub = other;
    second.info.sub = other;
    expectMemoRedirect(await second.finish(), "account");
    expect(await getGrant(await memoContext())).toBeNull();
  });

  it("토큰 교환 중 로그아웃하면 늦게 돌아온 자격정보를 저장하지 않는다", async () => {
    const { late, release } = await holdExchange(await authorize());
    await endMemoSession();
    release();
    expectMemoRedirect(await late, "expired");
    expect(await getGrant(await memoContext())).toBeNull();
    expect([...records.keys()].filter(key => key.includes(":{identity}:"))).toHaveLength(0);
    const second = randomUUID();
    vi.stubEnv("DRIVE_MEMO_PILOT_USER_IDS", [user, second].join(","));
    login(second, randomUUID());
    expectMemoRedirect(await (await authorize()).finish());
    expect((await currentStatus()).connected).toBe(true);
  });

  it("승인된 다른 UUID가 같은 Google 주체의 토큰을 동시에 등록해도 하나만 연결한다", async () => {
    const secondUser = randomUUID();
    vi.stubEnv("DRIVE_MEMO_PILOT_USER_IDS", [user, secondUser].join(","));
    const firstCtx = await memoContext();
    const { late, release } = await holdExchange(await authorize());
    login(secondUser, randomUUID());
    const second = await authorize();
    try {
      expectMemoRedirect(await second.finish());
    } finally {
      release();
    }
    expectMemoRedirect(await late, "account");
    expect(await getGrant(firstCtx)).toBeNull();
    expect(await getGrant(await memoContext())).not.toBeNull();
    expect([...records.keys()].filter(key => key.includes(":grant:"))).toHaveLength(1);
  });

  it("해제 시 출처·전용 헤더·로그인·소유자와 연결값을 확인하고 다른 계정의 요청을 거부한다", async () => {
    expectMemoRedirect(await (await authorize()).finish());
    const before = await currentStatus();
    expect(before.connection).toMatch(/^[\w-]{43}$/);
    expect(JSON.stringify(before)).not.toContain(access);
    expect((await pause(before, "https://other.invalid")).status).toBe(403);
    expect((await pause(before, origin, "")).status).toBe(400);
    expect((await pause(before, origin, "1", "text/plain")).status).toBe(400);
    expect((await pause({ owner: before.owner })).status).toBe(400);
    expect((await pause({ owner: randomUUID(), connection: before.connection })).status).toBe(403);
    expect((await pause({ owner: before.owner, connection: randomUUID() })).status).toBe(401);
    mocks.auth.mockResolvedValueOnce({ ok: false });
    expect((await pause(before)).status).toBe(401);
    const other = randomUUID();
    vi.stubEnv("DRIVE_MEMO_PILOT_USER_IDS", [user, other].join(","));
    login(other, randomUUID(), other, randomUUID());
    expect((await pause(before)).status).toBe(403);
    login(user, session);
    expect(await currentStatus()).toEqual(before);
  });

  it("시범 메모 해제는 모든 기기의 이전 권한과 대기 중 동의만 막고 파일 위치를 보존한다", async () => {
    expectMemoRedirect(await (await authorize()).finish());
    const firstCtx = await memoContext();
    const first = await currentStatus();
    const head = memoKey(firstCtx, "head");
    const pointer = randomUUID();
    records.set(head, { value: pointer, expires: Infinity });
    login(user, randomUUID());
    expectMemoRedirect(await (await authorize()).finish());
    const second = await currentStatus();
    expect(second.owner).toBe(first.owner);
    expect(second.connection).not.toBe(first.connection);
    expect(await getGrant(firstCtx)).not.toBeNull();
    const pending = await authorize();
    const calls = http.mock.calls.length;
    const res = await pause({ owner: second.owner, connection: second.connection });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(await res.json()).toEqual({ connected: false, owner: first.owner });
    expect(records.get(head)?.value).toBe(pointer);
    expect(await getGrant(firstCtx)).toBeNull();
    expect(await currentStatus()).toEqual({ enabled: true, owner: first.owner, connected: false, paused: true });
    expect(await (await read()).json()).toEqual({ owner: first.owner, connected: false, paused: true });
    expectMemoRedirect(await pending.finish(), "expired");
    expect(http).toHaveBeenCalledTimes(calls);
    expectMemoRedirect(await (await authorize()).finish());
    const again = await currentStatus();
    expect(again.connected).toBe(true);
    expect(again.connection).not.toBe(second.connection);
    expect(await getGrant(firstCtx)).toBeNull();
    expect((await pause(second)).status).toBe(401);
    expect(await currentStatus()).toEqual(again);
    expect(records.get(head)?.value).toBe(pointer);
  });

  it("다른 세션의 인증 교환 도중 해제해도 늦은 콜백이 권한을 복원하지 못한다", async () => {
    expectMemoRedirect(await (await authorize()).finish());
    const first = await currentStatus();
    login(user, randomUUID());
    const secondCtx = await memoContext();
    const { late, release } = await holdExchange(await authorize());
    login(user, session);
    try {
      expect((await pause(first)).status).toBe(200);
    } finally {
      release();
    }
    expectMemoRedirect(await late, "expired");
    expect(await getGrant(secondCtx)).toBeNull();
    expect(await currentStatus()).toMatchObject({ paused: true, connected: false });
    expect(records.has(grantKey(secondCtx))).toBe(false);
  });

  it("같은 세션의 이전 동의 응답을 재생해도 지금 연결된 권한을 덮어쓰지 않는다", async () => {
    const older = await authorize();
    const latest = await authorize();
    expectMemoRedirect(await latest.finish());
    const current = await currentStatus();
    expectMemoRedirect(await older.finish(), "expired");
    expect(latest.token).toHaveBeenCalledTimes(1);
    expect(await currentStatus()).toEqual(current);
  });

  it("정상적인 재연결 중에는 세션 순번이 자연 만료되지 않는다", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    expectMemoRedirect(await (await authorize()).finish());
    const first = await currentStatus();
    vi.setSystemTime(Date.now() + 899000);
    const next = await authorize();
    vi.setSystemTime(Date.now() + 5000);
    expectMemoRedirect(await next.finish());
    expect((await currentStatus()).connection).not.toBe(first.connection);
  });

  it("기존 형식의 유효한 연결은 유지하며 해제 후에는 이전 권한을 다시 사용하지 않는다", async () => {
    const ctx = await memoContext();
    const expires = Date.now() + 60_000;
    const legacy = { value: encryptIntegrationCredentials({ token: access, session: ctx.session, expires }), expires };
    records.set(grantKey(ctx), legacy);
    const before = await currentStatus();
    expect(before.connected).toBe(true);
    expect((await pause(before)).status).toBe(200);
    records.set(grantKey(ctx), legacy);
    expect(await getGrant(ctx)).toBeNull();
    expect(await currentStatus()).toMatchObject({ connected: false, paused: true });
  });

  it("구버전 연결을 확인하는 순간 자격정보가 제거되면 소유자도 등록하지 않는다", async () => {
    const ctx = await memoContext();
    const expires = Date.now() + 60_000;
    const raw = encryptIntegrationCredentials({ token: access, session: ctx.session, expires });
    records.set(grantKey(ctx), { value: raw, expires });
    const reading = getGrant(ctx);
    records.delete(grantKey(ctx));
    expect(await reading).toBeNull();
    expect([...records.keys()].filter(key => key.includes(":{identity}:"))).toHaveLength(0);
  });
});

it("세션을 닫으면 저장 권한이 사라지고 같은 계정의 초안 확인용 식별값은 유지된다", async () => {
  const { finish } = await authorize();
  expectMemoRedirect(await finish());
  const before = await (await status(statusRequest())).json();
  expect(before.connected).toBe(true);
  await endMemoSession();
  expect(await (await status(statusRequest())).json()).toEqual({
    enabled: true, connected: false, owner: before.owner, paused: false,
  });
  expect(await (await read()).json()).toEqual({ connected: false, owner: before.owner, paused: false });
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
  expect(await (await read()).json()).toEqual({ connected: false, owner: (await memoContext()).owner, paused: false });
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

it("바리스타 개인화는 같은 출처와 시범 계정의 본인 세션에서만 시작한다", async () => {
  const { owner } = await memoContext();
  const begin = (from = origin, marker = "1") => personalize(new NextRequest(origin + "/api/drive-memo/personalization", {
    method: "POST", headers: { Origin: from, "Content-Type": "application/json", "X-CoffeeTide-Memo": marker },
    body: JSON.stringify({ action: "begin", owner }),
  }));
  expect(await (await begin()).json()).toEqual({ permit: null, revision: "off", external: false });
  expect((await begin("https://other.invalid")).status).toBe(403);
  expect((await begin(origin, "")).status).toBe(400);
  login(randomUUID(), randomUUID());
  const denied = await begin();
  expect(denied.status).toBe(403);
  expect(await denied.json()).toEqual({ error: "disabled" });
  mocks.auth.mockResolvedValue({ ok: false });
  expect((await begin()).status).toBe(401);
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
