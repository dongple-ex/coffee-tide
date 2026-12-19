import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { expect, it, vi } from "vitest";

const source = ts.createSourceFile("page.tsx", readFileSync(new URL("./page.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const declarations: string[] = [];
let diagnosis = "";
function visit(node: ts.Node) {
  if (ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration =>
    ["mailRequestIdRef", "lastDiagnosedMailRequestRef", "mailChangeRef", "fetchMails"].includes(declaration.name.getText(source))
  )) {
    declarations.push(node.getText(source));
  }
  if (ts.isFunctionDeclaration(node) && node.name?.text === "disconnect") {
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
    fetch: vi.fn(), fetchLimit: 20, showToast: vi.fn(),
    setPhase: vi.fn(), setSessionExpired: vi.fn(), setFetchFailed: vi.fn(),
    setConnections: vi.fn(), setServerMails: vi.fn(), setErrors: vi.fn(), setAiError: vi.fn(), setDismissed: vi.fn(),
  };
  const page = runInNewContext(`${code}\n({ fetchMails, disconnect, diagnose })`, context) as {
    fetchMails: (silent?: boolean) => Promise<unknown>;
    disconnect: (route: string) => Promise<void>;
    diagnose: (json: object, mailChange?: number) => void;
  };
  return { ...context, ...page };
}

const data = { mails: [{ id: "fresh" }], connections: { naver: false } };

it.each(["http", "network"])("해제 요청 실패(%s) 시 재시도만 안내한다", async failure => {
  const page = fixture();
  if (failure === "http") {
    page.fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
  } else {
    page.fetch.mockRejectedValueOnce(new TypeError("offline"));
  }
  await page.disconnect("mail/naver");
  expect(page.fetch).toHaveBeenCalledOnce();
  expect(page.showToast).toHaveBeenCalledOnce();
  expect(page.showToast).toHaveBeenCalledWith(expect.stringContaining("다시 시도"));
});

it("해제에 성공하면 완료를 알리고 메일을 다시 수집한다", async () => {
  const page = fixture();
  page.fetch.mockResolvedValueOnce(Response.json({ success: true })).mockResolvedValueOnce(Response.json(data));
  await page.disconnect("mail/kakao");
  expect(page.showToast).toHaveBeenCalledWith(expect.stringContaining("연결을 풀어"));
  expect(page.fetch).toHaveBeenNthCalledWith(2, "/api/mails?limit=20");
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
