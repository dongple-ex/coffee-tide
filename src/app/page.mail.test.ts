import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { IMAP_MAIL_PROVIDER_IDS, IMAP_MAIL_PROVIDERS, type ImapMailProviderId } from "@/lib/mail/imapMailProviders";

const source = ts.createSourceFile("page.tsx", readFileSync(new URL("./page.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const declarations: string[] = [];
let diagnosis = "";
function visit(node: ts.Node) {
  if (ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration =>
    ["mailRequestIdRef", "lastDiagnosedMailRequestRef", "mailChangeRef", "mailDisconnectRef", "mailLimitRef", "pendingMailRef", "collectMails", "fetchMails", "enterDashboard", "finishGoogleIdSignIn", "stopMailSync"].includes(declaration.name.getText(source))
  )) {
    declarations.push(node.getText(source));
  }
  if (ts.isFunctionDeclaration(node) && (node.name?.text === "disconnect" || node.name?.text === "connectMail")) {
    declarations.push(node.getText(source));
  }
  if (ts.isIfStatement(node) && node.expression.getText(source).startsWith("json.connections")) {
    diagnosis = node.getText(source);
  }
  ts.forEachChild(node, visit);
}
visit(source);
if (!diagnosis) {
  throw new Error("Missing connection diagnosis handler");
}
const code = ts.transpileModule(`${declarations.join("\n")}\nfunction diagnose(json, mailChange = mailChangeRef.current) { ${diagnosis} }`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

function fixture() {
  const context = {
    useCallback: (fn: unknown) => fn, useRef: (current: number) => ({ current }),
    fetch: vi.fn(), fetchLimit: 20, showToast: vi.fn(), AbortController, IMAP_MAIL_PROVIDERS, IMAP_MAIL_PROVIDER_IDS,
    signupSites: { forget: vi.fn() },
    setConnectingMail: vi.fn(), setDisconnectingMail: vi.fn(),
    setAuthUserEmail: vi.fn(), setAuthBusy: vi.fn(),
    setPhase: vi.fn(), setSessionExpired: vi.fn(), setFetchFailed: vi.fn(),
    setMailLoaded: vi.fn(), setConnections: vi.fn(), setServerMails: vi.fn(), setErrors: vi.fn(), setAiError: vi.fn(), setDismissed: vi.fn(),
  };
  const page = runInNewContext(`${code}\n({ fetchMails, connectMail, disconnect, diagnose, finishGoogleIdSignIn, stopMailSync })`, context) as {
    fetchMails: (silent?: boolean, limit?: number) => Promise<unknown>;
    finishGoogleIdSignIn: (email: string) => Promise<void>;
    stopMailSync: () => void;
    connectMail: (provider: ImapMailProviderId, email: string, password: string) => Promise<boolean>;
    disconnect: (route: string) => Promise<void>;
    diagnose: (json: object, mailChange?: number) => void;
  };
  return { ...context, ...page };
}

const data = { mails: [{ id: "fresh" }], connections: { naver: false } };

it.each(["network", "invalid-json", "rejected", "missing-email"])("IMAP 추가 실패(%s) 시 화면을 닫거나 재수집하지 않는다", async failure => {
  const page = fixture();
  if (failure === "network") {
    page.fetch.mockRejectedValueOnce(new TypeError("offline"));
  } else if (failure === "invalid-json") {
    page.fetch.mockResolvedValueOnce(new Response("invalid"));
  } else if (failure === "rejected") {
    page.fetch.mockResolvedValueOnce(Response.json({ error: "권한 확인 필요" }, { status: 401 }));
  } else {
    page.fetch.mockResolvedValueOnce(Response.json({ success: true }));
  }
  await expect(page.connectMail("naver", "demo", crypto.randomUUID())).resolves.toBe(false);
  expect(page.setConnectingMail.mock.calls).toEqual([["naver"], [null]]);
  expect(page.fetch).toHaveBeenCalledOnce();
  expect(page.setConnections).not.toHaveBeenCalled();
  expect(page.showToast).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(failure === "rejected" ? "권한 확인 필요" : "확인"));
});

it.each(["naver", "kakao"] as const)("서버에서 %s 추가를 확인하면 정규화된 주소를 표시하고 다시 수집한다", async provider => {
  const page = fixture();
  const email = `demo@${provider}.com`;
  const password = crypto.randomUUID();
  const current = { [provider]: true, [`${provider}Email`]: email };
  page.fetch.mockResolvedValueOnce(Response.json({ success: true, email }))
    .mockResolvedValueOnce(Response.json({ ...data, connections: current }));
  await expect(page.connectMail(provider, "demo", password)).resolves.toBe(true);
  expect(page.setConnectingMail.mock.calls).toEqual([[provider], [null]]);
  expect(page.fetch).toHaveBeenNthCalledWith(1, `/api/auth/mail/${provider}`, expect.objectContaining({
    method: "POST", body: JSON.stringify({ action: "connect", email: "demo", password }),
  }));
  expect(page.setConnections.mock.calls[0][0]({ google: true })).toEqual({ google: true, ...current });
  expect(page.setErrors.mock.calls[0][0]({ [provider]: "이전 오류", llm: "유지" })).toEqual({ llm: "유지" });
  expect(page.fetch).toHaveBeenNthCalledWith(2, "/api/mails?limit=20", { signal: expect.any(AbortSignal) });
});

it("로그인 성공 후 수집이 끝나지 않아도 대시보드를 연다", async () => {
  const page = fixture();
  const waiting = Promise.withResolvers<Response>();
  page.fetch.mockResolvedValueOnce(Response.json({ success: true })).mockReturnValueOnce(waiting.promise);
  const signingIn = page.finishGoogleIdSignIn("guest@example.invalid");
  await vi.waitFor(() => expect(page.fetch).toHaveBeenCalledTimes(2));
  try {
    expect(page.setPhase).toHaveBeenCalledWith("ready");
    expect(page.setAuthBusy).toHaveBeenCalledWith(false);
    expect(page.setServerMails).not.toHaveBeenCalledWith(data.mails);
  } finally {
    waiting.resolve(Response.json(data));
    await signingIn;
  }
  await vi.waitFor(() => expect(page.setServerMails).toHaveBeenCalledWith(data.mails));
});

it("첫 수집 도중 인증이 만료되어도 이미 열린 작성 화면을 유지한다", async () => {
  const page = fixture();
  page.fetch.mockResolvedValueOnce(Response.json({ success: true })).mockResolvedValueOnce(new Response(null, { status: 401 }));
  await page.finishGoogleIdSignIn("guest@example.invalid");
  await vi.waitFor(() => expect(page.setPhase).toHaveBeenCalledTimes(2));
  expect(page.setPhase).toHaveBeenNthCalledWith(1, "ready");
  expect(page.setSessionExpired).toHaveBeenLastCalledWith(true);
  expect(page.setPhase.mock.calls[1][0]("ready")).toBe("ready");
});

it("로그아웃 중 중단한 요청이 끝나도 이전 메일을 다시 표시하지 않는다", async () => {
  const page = fixture();
  const waiting = Promise.withResolvers<Response>();
  page.fetch.mockReturnValueOnce(waiting.promise);
  const pending = page.fetchMails(true);
  page.stopMailSync();
  expect(page.fetch.mock.calls[0][1].signal.aborted).toBe(true);
  waiting.resolve(Response.json(data));
  await expect(pending).resolves.toBeNull();
  expect(page.setServerMails).not.toHaveBeenCalled();
  expect(page.setConnections).not.toHaveBeenCalled();
});

it("로그인에 실패하면 대시보드를 열거나 메일을 가져오지 않는다", async () => {
  const page = fixture();
  page.fetch.mockResolvedValueOnce(Response.json({}, { status: 401 }));
  await expect(page.finishGoogleIdSignIn("guest@example.invalid")).rejects.toThrow();
  expect(page.fetch).toHaveBeenCalledOnce();
  expect(page.setPhase).not.toHaveBeenCalled();
});

it("같은 수집이 진행 중이면 자동 갱신은 진행 중인 결과를 공유한다", async () => {
  const page = fixture();
  const waiting = Promise.withResolvers<Response>();
  page.fetch.mockReturnValue(waiting.promise);
  const initial = page.fetchMails();
  const poll = page.fetchMails(true);
  waiting.resolve(Response.json(data));
  expect(await Promise.all([initial, poll])).toEqual([data, data]);
  expect(page.fetch).toHaveBeenCalledOnce();
  expect(page.setServerMails).toHaveBeenCalledOnce();
});

it("항목이 더 사라지지 않았으면 기존 숨김 목록을 보존한다", async () => {
  const page = fixture();
  page.fetch.mockResolvedValueOnce(Response.json(data));
  await page.fetchMails(true);
  const current = ["fresh"];
  expect(page.setDismissed.mock.calls[0][0](current)).toBe(current);
});

it("수집 상한이 바뀌면 늦게 온 응답을 버리고 새 상한의 결과만 반영한다", async () => {
  const page = fixture();
  const waiting = Promise.withResolvers<Response>();
  page.fetch.mockReturnValueOnce(waiting.promise).mockResolvedValueOnce(Response.json(data));
  const old = page.fetchMails(true);
  await page.fetchMails(true, 10);
  waiting.resolve(Response.json({ mails: [], connections: {} }));
  await old;
  expect(page.fetch.mock.calls.map(([url]) => url)).toEqual(["/api/mails?limit=20", "/api/mails?limit=10"]);
  expect(page.setServerMails).toHaveBeenCalledExactlyOnceWith(data.mails);
});

it.each(["http", "network"])("해제 요청 실패(%s) 시 재시도만 안내한다", async failure => {
  const page = fixture();
  if (failure === "http") {
    page.fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
  } else {
    page.fetch.mockRejectedValueOnce(new TypeError("offline"));
  }
  await page.disconnect("mail/naver");
  expect(page.setDisconnectingMail.mock.calls).toEqual([["mail/naver"], [null]]);
  expect(page.fetch).toHaveBeenCalledOnce();
  expect(page.showToast).toHaveBeenCalledOnce();
  expect(page.showToast).toHaveBeenCalledWith(expect.stringContaining("다시 시도"));
  expect(page.signupSites.forget).not.toHaveBeenCalled();
});

it("해제에 성공하면 완료를 알리고 메일을 다시 수집한다", async () => {
  const page = fixture();
  page.fetch.mockResolvedValueOnce(Response.json({ success: true })).mockResolvedValueOnce(Response.json(data));
  await page.disconnect("mail/kakao");
  expect(page.signupSites.forget).toHaveBeenCalledExactlyOnceWith("kakao");
  expect(page.showToast).toHaveBeenCalledWith(expect.stringContaining("연결을 풀어"));
  expect(page.fetch).toHaveBeenNthCalledWith(2, "/api/mails?limit=20", { signal: expect.any(AbortSignal) });
});

it("메일함 해제 후 계정 상태를 다시 확인할 때까지 중복 작업을 막는다", async () => {
  const page = fixture();
  const refresh = Promise.withResolvers<Response>();
  page.fetch.mockResolvedValueOnce(Response.json({ success: true })).mockReturnValueOnce(refresh.promise);
  const pending = page.disconnect("mail/kakao");
  await vi.waitFor(() => expect(page.fetch).toHaveBeenCalledTimes(2));
  expect(page.setDisconnectingMail.mock.calls).toEqual([["mail/kakao"]]);
  refresh.resolve(Response.json({ mails: [], connections: { kakao: false } }));
  await pending;
  expect(page.setDisconnectingMail.mock.calls).toEqual([["mail/kakao"], [null]]);
});

it("화면이 갱신되기 전 해제를 연속 호출해도 한 번만 전송하고 실패 후 재시도를 허용한다", async () => {
  const page = fixture();
  const pending = Promise.withResolvers<Response>();
  page.fetch.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(new Response(null, { status: 503 }));
  const first = page.disconnect("mail/naver");
  const duplicate = page.disconnect("mail/naver");
  expect(page.fetch).toHaveBeenCalledOnce();
  pending.resolve(new Response(null, { status: 503 }));
  await Promise.all([first, duplicate]);
  await page.disconnect("mail/naver");
  expect(page.fetch).toHaveBeenCalledTimes(2);
});

it.each(["401", "json", "network"])("늦은 이전 요청(%s)이 새 메일과 연결 상태를 바꾸지 않는다", async step => {
  const page = fixture();
  const delayed = Promise.withResolvers<unknown>();
  const reading = Promise.withResolvers<void>();
  if (step === "json") {
    page.fetch.mockResolvedValueOnce({ ok: true, json: () => { reading.resolve(); return delayed.promise; } });
  } else {
    page.fetch.mockReturnValueOnce(delayed.promise);
  }
  const first = page.fetchMails(true);
  if (step === "json") {
    await reading.promise;
  }
  page.fetch.mockResolvedValueOnce(Response.json(data));
  await page.fetchMails();
  if (step === "network") {
    delayed.reject(new TypeError("offline"));
  } else {
    delayed.resolve(step === "401" ? new Response(null, { status: 401 }) : { mails: [], connections: { naver: true } });
  }
  await first;
  expect(page.setServerMails).toHaveBeenCalledExactlyOnceWith(data.mails);
  expect(page.setConnections).toHaveBeenCalledExactlyOnceWith(data.connections);
  expect(page.setSessionExpired).toHaveBeenCalledExactlyOnceWith(false);
  expect(page.setFetchFailed).toHaveBeenCalledExactlyOnceWith(false);
});

it("초기 로딩 중 자동 조회가 먼저 만료되면 로그인 화면으로 돌아간다", async () => {
  const page = fixture();
  page.fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await page.fetchMails(true);
  const phase = page.setPhase.mock.calls[0][0];
  expect(phase("loading")).toBe("landing");
  expect(phase("ready")).toBe("ready");
});

it("진단 결과로 이전 메일 오류를 정리하고 샘플 표시를 유지한다", () => {
  const page = fixture();
  page.diagnose({ connections: { naver: true }, connection_errors: { kakao: "새 오류" } });
  const mergeErrors = page.setErrors.mock.calls[0][0];
  expect(mergeErrors({ naver: "이전 오류", kakao: "이전 오류", llm: "유지" })).toEqual({ kakao: "새 오류", llm: "유지" });
  expect(mergeErrors({ kakao: "이전 오류" })).toEqual({ kakao: "새 오류" });
  const update = page.setConnections.mock.calls[0][0];
  expect(update({ mock: true })).toMatchObject({ mock: true });
  expect(update(null)).toEqual({ naver: true });
});

it("해제 전에 시작한 진단은 해제 후의 연결을 복원하지 않는다", async () => {
  const page = fixture();
  page.fetch.mockResolvedValueOnce(Response.json({ success: true })).mockResolvedValueOnce(Response.json(data));
  await page.disconnect("mail/naver");
  page.diagnose({ connections: { naver: true } }, 0);
  await vi.waitFor(() => expect(page.setConnections).toHaveBeenCalledExactlyOnceWith(data.connections));
});

it("처음 받은 샘플 표시가 더 빠른 진단 결과에 가려지지 않는다", async () => {
  const page = fixture();
  page.fetch.mockResolvedValueOnce(Response.json({ ...data, connections: { naver: true, mock: true } }));
  const pending = page.fetchMails(true);
  page.diagnose({ connections: { kakao: true } });
  await pending;
  expect(page.setConnections.mock.calls[1][0]({ kakao: true })).toEqual({ kakao: true, mock: true });
});

it("진단 전에 시작한 수집은 메일을 반영하되 진단 결과를 덮지 않는다", async () => {
  const page = fixture();
  page.fetch.mockResolvedValueOnce(Response.json(data));
  const pending = page.fetchMails();
  page.diagnose({ connections: { naver: true, kakao: true } });
  await pending;
  expect(page.setServerMails).toHaveBeenCalledWith(data.mails);
  expect(page.setConnections).toHaveBeenCalledOnce();
  expect(page.setErrors).toHaveBeenCalledOnce();
  expect(page.setErrors.mock.calls[0][0]({ naver: "이전 오류", kakao: "이전 오류" })).toBeUndefined();
});
