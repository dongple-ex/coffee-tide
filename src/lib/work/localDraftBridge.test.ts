import { createHash, randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askTerminalAi, buildTerminalAiPrompt, registerTerminalAi, terminalAiConfig, terminalAiStatus } from "../ai/desktopAi";
import { confirmLocalReload, discardLocalApproval, localDraftBlock, prepareLocalDraft, runLocalDraft, type LocalDraftStatus } from "./localDraftBridge";

const fetchLocal = globalThis.fetch;
const prompt = "자료 A에서 합성 초안 작성";
const provider = "codex_cli";
const model = "mock-configured";
const prepare = (input = prompt) => prepareLocalDraft(provider, randomUUID(), input);
const run = (status: LocalDraftStatus, input = prompt, confirm = false, signal = new AbortController().signal) =>
  runLocalDraft(status, input, confirm, signal);
const pair = (version?: 1) => registerTerminalAi(randomBytes(32).toString("hex"), true, version);

let disconnect: () => void;
let override: Record<string, unknown>;
let ticket: string;
const requests: { route: string; body: Record<string, unknown> }[] = [];
const bridge = vi.fn(async (url: string, options: RequestInit) => {
  const route = new URL(url).pathname;
  const body = JSON.parse(options.body as string);
  requests.push({ route, body });
  if (route === "/ai/status") {
    return Response.json({
      ...body, model, ticket, account: { loggedIn: true, authMethod: "ChatGPT", email: "PRIVATE" },
      accountGeneration: 1, billingRevision: 1, billingMode: "subscription", apiKeyOverride: false,
      extraCharges: "blocked", remaining: "available", modelAllowed: true, allowUnknownRemaining: false,
      unrelated: "PRIVATE", ...override,
    });
  }
  if (route === "/ai/work-confirm") {
    return Response.json({ ...body, ticket: randomBytes(32).toString("hex"), confirmedOnPc: true });
  }
  if (route === "/ai/chat") {
    return Response.json({ requestId: body.requestId, provider: body.provider, answer: "합성 응답", configuredModel: model });
  }
  if (route === "/ai/config" || route === "/ai/cancel") { return Response.json({}); }
  throw new Error("예상하지 않은 요청");
});

beforeEach(() => {
  requests.length = 0;
  override = {};
  ticket = randomBytes(32).toString("hex");
  vi.stubGlobal("fetch", bridge);
  disconnect = pair(1);
});
afterEach(() => { disconnect(); bridge.mockClear(); vi.unstubAllGlobals(); });

describe("PC 단건 업무 작성", () => {
  it.each(["reported-1", undefined, "name with spaces"])("응답에 명시된 모델만 구분하고 승인 티켓은 기록하지 않는다 %s", async modelId => {
    const status = await prepare();
    const receipt = vi.fn();
    bridge.mockResolvedValueOnce(Response.json({ requestId: status.requestId, provider, answer: "결과", configuredModel: model, model: modelId }));
    await expect(runLocalDraft(status, prompt, false, new AbortController().signal, undefined, receipt)).resolves.toBe("결과");
    expect(receipt.mock.calls).toEqual([[{ provider, configuredModel: model, responseModel: modelId === "reported-1" ? modelId : undefined,
      requestId: status.requestId, executionHash: status.executionHash, bytes: Buffer.byteLength(prompt) }]]);
    expect(JSON.stringify(receipt.mock.calls)).not.toContain(ticket);
  });

  it("전송 직전에만 조회용 메타데이터를 넘기고 확인이 실패하면 보내지 않는다", async () => {
    const record = vi.fn();
    const signal = new AbortController().signal;
    await expect(runLocalDraft(await prepare(), "다른 입력", false, signal, record)).rejects.toThrow();
    expect(record).not.toHaveBeenCalled();
    const status = await prepare();
    record.mockImplementationOnce(() => {
      expect(requests.some(row => row.route === "/ai/chat")).toBe(false);
    });
    await runLocalDraft(status, prompt, false, signal, record);
    expect(record.mock.calls).toEqual([[{
      workInputVersion: 1, provider, requestId: status.requestId, executionHash: status.executionHash,
    }]]);
    record.mockImplementationOnce(() => { throw new Error("기록 실패"); });
    await expect(runLocalDraft(await prepare(), prompt, false, signal, record)).rejects.toThrow("기록 실패");
    expect(requests.filter(row => row.route === "/ai/chat")).toHaveLength(1);
  });

  it("일반 대화 12회 후 최초 확인에 지문만 보내고 한 번 확인한 본문만 전송한다", async () => {
    const history = [{ role: "user" as const, text: "일반 대화 표식" }];
    for (let i = 0; i < 12; i++) {
      await askTerminalAi(provider, buildTerminalAiPrompt("일반 질문", {}, history));
    }
    const previous = terminalAiStatus(provider);
    const requestId = randomUUID();
    const status = await prepareLocalDraft(provider, requestId, prompt);
    const executionHash = createHash("sha256").update(prompt).digest("hex");
    const common = { workInputVersion: 1, provider, requestId, executionHash };
    expect(requests[12]).toEqual({ route: "/ai/status", body: common });
    expect(JSON.stringify(status)).not.toContain("PRIVATE");
    expect(localDraftBlock(status, false)).toBeNull();
    await expect(run(status)).resolves.toBe("합성 응답");
    expect(requests[13]).toEqual({ route: "/ai/chat", body: { ...common, prompt, ticket, confirmUnknownRemaining: false } });
    expect(terminalAiStatus(provider)).toBe(previous);
    expect(bridge.mock.calls[13][1]).toMatchObject({ redirect: "error", credentials: "omit" });
  });

  it.each([
    { billingMode: "api" }, { billingMode: "unknown" }, { apiKeyOverride: true }, { apiKeyOverride: null },
    { account: { loggedIn: null } }, { account: { loggedIn: true, authMethod: "Claude 구독" } },
    { modelAllowed: false }, { extraCharges: "possible" }, { extraCharges: "unknown" },
    { remaining: "exhausted" }, { remaining: "unknown" },
  ])("추가 비용 또는 미확인 경로는 직접 동의해도 보내지 않는다 %j", async change => {
    override = change;
    const status = await prepare();
    expect(localDraftBlock(status, true)).toBeTruthy();
    await expect(run(status, prompt, true)).rejects.toThrow();
    expect(requests.map(entry => entry.route)).toEqual(["/ai/status"]);
  });

  it.each([
    ["reload_unverified", "자동 충전"],
    ["claude_credits_unverified", "Claude"],
    ["credits_available", "크레딧"],
    ["credits_unverified", "잔액"],
    ["account_mismatch", "계정"],
    ["limit_reached", "한도"],
    ["model_unverified", "모델"],
    ["usage_unverified", "구독"],
    ["personal_only", "개인"],
    ["api_override", "API"],
  ])("%s 판정 시 사유를 구분하고 미확인 본문을 보내지 않는다", async (billingCheck, reason) => {
    override = { billingCheck, extraCharges: "unknown", modelAllowed: false };
    const status = await prepare();
    expect(localDraftBlock(status, false)).toContain(reason);
    await expect(run(status, prompt, true)).rejects.toThrow(reason);
    expect(requests.map(entry => entry.route)).toEqual(["/ai/status"]);
  });

  it("서로 모순된 과금 판정이나 알 수 없는 사유로 실행하지 않는다", async () => {
    for (const billingCheck of ["reload_unverified", "credits_available", "unknown_code"]) {
      override = { billingCheck };
      await expect(prepare().then(status => run(status))).rejects.toThrow();
    }
    expect(requests.every(entry => entry.route === "/ai/status")).toBe(true);
  });

  const max = {
    account: { loggedIn: true, authMethod: "Claude 구독" }, billingCheck: "claude_reload_unverified",
    extraCharges: "unknown", remaining: "available", canConfirmClaudeMax: true,
  };
  const prepareMax = () => prepareLocalDraft("claude_cli", randomUUID(), prompt);

  it("Claude Max는 PC에서 직접 확인한 한 건에만 교체한 승인 번호를 보내고 조회 결과를 보존한다", async () => {
    override = max;
    const signal = new AbortController().signal;
    const initial = await prepareMax();
    expect(initial.canConfirmClaudeMax).toBe(true);
    expect(initial.canConfirmReload).toBeUndefined();
    await expect(run(initial)).rejects.toThrow("Claude");
    await expect(run(initial, prompt, true)).rejects.toThrow("Claude");
    const approved = await confirmLocalReload(initial, signal);
    expect(approved).toMatchObject({ extraCharges: "unknown", remaining: "available", allowUnknownRemaining: false });
    expect(approved.canConfirmClaudeMax).toBeUndefined();
    expect(approved.ticket).not.toBe(ticket);
    expect(requests[1]).toEqual({ route: "/ai/work-confirm", body: { ...requests[0].body, ticket } });
    expect(requests[1].body).not.toHaveProperty("prompt");
    expect(requests[1].body).not.toHaveProperty("account");
    await expect(run(initial)).rejects.toThrow();
    await expect(run(approved, prompt, true)).rejects.toThrow();
    await expect(run({ ...approved })).rejects.toThrow();
    await expect(run(approved)).resolves.toBe("합성 응답");
    await expect(run(approved)).rejects.toThrow();
    expect(requests[2].body).toEqual({ ...requests[0].body, ticket: approved.ticket, prompt, confirmUnknownRemaining: false });
    expect(requests.map(r => r.route)).toEqual(["/ai/status", "/ai/work-confirm", "/ai/chat"]);
  });

  it.each([
    { canConfirmReload: true }, { canConfirmClaudeMax: "true" }, { allowUnknownRemaining: true },
    { account: { loggedIn: true, authMethod: "ChatGPT" } }, { account: { loggedIn: false, authMethod: "Claude 구독" } },
    { billingCheck: "reload_unverified" }, { billingMode: "api" }, { apiKeyOverride: true }, { apiKeyOverride: null },
    { modelAllowed: false }, { remaining: "unknown" }, { remaining: "exhausted" }, { extraCharges: "possible" },
    { billingCheck: "claude_credits_unverified" }, { billingCheck: "claude_credits_unverified", remaining: "unknown" },
  ])("Claude Max 승인 조건이 다르면 확인창을 요청하지 않는다 %j", async change => {
    override = { ...max, ...change };
    await expect(prepareMax()).rejects.toThrow("확인 정보");
    expect(requests.map(r => r.route)).toEqual(["/ai/status"]);
  });

  it("Claude Max 한도나 추가 크레딧 사용 여부가 미확인이면 PC 확인과 잔여량 동의로 대체할 수 없다", async () => {
    override = { ...max, billingCheck: "claude_credits_unverified", canConfirmClaudeMax: undefined, remaining: "unknown" };
    const status = await prepareMax();
    await expect(confirmLocalReload(status, new AbortController().signal)).rejects.toThrow();
    await expect(run(status, prompt, true)).rejects.toThrow("Claude");
    expect(requests.map(r => r.route)).toEqual(["/ai/status"]);
  });

  it("Codex와 Claude Max의 확인 후보를 섞거나 PC 승인을 상태 응답으로 대체할 수 없다", async () => {
    override = { ...max, confirmedOnPc: true };
    await expect(prepare()).rejects.toThrow("확인 정보");
    await expect(run(await prepareMax())).rejects.toThrow("Claude");
    override = { ...max, canConfirmClaudeMax: undefined };
    await expect(confirmLocalReload(await prepareMax(), new AbortController().signal)).rejects.toThrow();
    expect(requests.map(r => r.route)).toEqual(["/ai/status", "/ai/status", "/ai/status"]);
  });

  it("Claude Max 확인에 다른 제공자의 승인이 오면 승인 번호를 폐기한다", async () => {
    override = max;
    const initial = await prepareMax();
    bridge.mockResolvedValueOnce(Response.json({
      ...requests[0].body, provider: "codex_cli", confirmedOnPc: true, ticket: randomBytes(32).toString("hex"),
    }));
    await expect(confirmLocalReload(initial, new AbortController().signal)).rejects.toThrow("PC 직접 확인");
    expect(requests.at(-1)).toEqual({ route: "/ai/cancel", body: { requestId: initial.requestId } });
    await expect(run(initial)).rejects.toThrow();
    expect(requests.some(r => r.route === "/ai/chat")).toBe(false);
  });

  it("PC 확인 시 본문을 보내지 않고 교체된 한 번 작성 권한만 사용한다", async () => {
    override = { billingCheck: "reload_unverified", extraCharges: "unknown", canConfirmReload: true };
    const initial = await prepare();
    await expect(run(initial)).rejects.toThrow("자동 충전");
    const controller = new AbortController();
    const confirming = confirmLocalReload(initial, controller.signal);
    await expect(confirmLocalReload(initial, controller.signal)).rejects.toThrow();
    const approved = await confirming;
    expect(approved.extraCharges).toBe("unknown");
    expect(approved.ticket).not.toBe(ticket);
    expect(requests[1]).toEqual({ route: "/ai/work-confirm", body: { ...requests[0].body, ticket } });
    await expect(run(initial)).rejects.toThrow();
    await expect(run(approved)).resolves.toBe("합성 응답");
    expect(requests[2].body.ticket).toBe(approved.ticket);
    await expect(run(approved)).rejects.toThrow();
    expect(requests.map(r => r.route)).toEqual(["/ai/status", "/ai/work-confirm", "/ai/chat"]);
  });

  it.each([{ remaining: "unknown" }, { apiKeyOverride: true }, { billingCheck: "credits_available" },
    { extraCharges: "possible" }, { modelAllowed: false }, { billingMode: "api" }, { canConfirmReload: "true" }])(
    "잘못된 PC 확인 후보를 거부한다 %o", async changes => {
      override = { billingCheck: "reload_unverified", extraCharges: "unknown", canConfirmReload: true, ...changes };
      await expect(prepare().then(s => confirmLocalReload(s, new AbortController().signal))).rejects.toThrow();
      expect(requests.map(r => r.route)).toEqual(["/ai/status"]);
    });

  it.each(["old-ticket", "wrong-hash", "cancelled", "wrong-request", "wrong-provider"])(
    "PC 확인 응답이 유효하지 않으면 본문을 보내지 않는다 %s", async problem => {
      override = { billingCheck: "reload_unverified", extraCharges: "unknown", canConfirmReload: true };
      const original = await prepare();
      const reply = { ...requests[0].body, ticket: randomBytes(32).toString("hex"), confirmedOnPc: true };
      if (problem === "old-ticket") { reply.ticket = ticket; }
      if (problem === "wrong-hash") { Object.assign(reply, { executionHash: "0".repeat(64) }); }
      if (problem === "cancelled") { reply.confirmedOnPc = false; }
      if (problem === "wrong-request") { Object.assign(reply, { requestId: randomUUID() }); }
      if (problem === "wrong-provider") { Object.assign(reply, { provider: "claude_cli" }); }
      bridge.mockResolvedValueOnce(Response.json(reply));
      await expect(confirmLocalReload(original, new AbortController().signal)).rejects.toThrow();
      await expect(run(original)).rejects.toThrow();
      expect(requests.some(r => r.route === "/ai/chat")).toBe(false);
    });

  it("PC 확인 직후 해시 계산 중 취소하면 본문을 보내지 않고 발급된 승인을 회수한다", async () => {
    override = { billingCheck: "reload_unverified", extraCharges: "unknown", canConfirmReload: true };
    const controller = new AbortController();
    const approved = await confirmLocalReload(await prepare(), controller.signal);
    const sending = run(approved, prompt, false, controller.signal);
    controller.abort();
    await expect(sending).rejects.toThrow();
    await discardLocalApproval(approved);
    expect(requests.map(r => r.route)).toEqual(["/ai/status", "/ai/work-confirm", "/ai/cancel"]);
    expect(requests[2].body).toEqual({ requestId: approved.requestId });
  });

  it("첫 조회 응답만으로 PC 직접 확인을 사칭할 수 없다", async () => {
    override = { billingCheck: "reload_unverified", extraCharges: "unknown", confirmedOnPc: true };
    await expect(prepare().then(s => run(s))).rejects.toThrow();
    expect(requests.map(r => r.route)).toEqual(["/ai/status"]);
  });

  it("허용된 잔여량 미확인은 이번 승인 한 번만 사용한다", async () => {
    override = { remaining: "unknown", allowUnknownRemaining: true, account: { loggedIn: true, authMethod: "Claude 구독" } };
    const status = await prepareLocalDraft("claude_cli", randomUUID(), prompt);
    await expect(run(status)).rejects.toThrow("동의");
    const results = await Promise.allSettled([run(status, prompt, true), run(status, prompt, true)]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(requests).toHaveLength(2);
    expect(requests[1].body.confirmUnknownRemaining).toBe(true);
  });

  it("구버전에서는 업무 자료를 보내지 않고 일반 대화는 유지한다", async () => {
    disconnect = pair();
    await expect(prepare()).rejects.toThrow("업데이트");
    expect(bridge).not.toHaveBeenCalled();
    await expect(askTerminalAi(provider, "일반 질문")).resolves.toMatchObject({ answer: "합성 응답" });
  });

  it.each([
    { provider: "claude_cli" }, { workInputVersion: 2 }, { requestId: randomUUID() },
    { ticket: "" }, { executionHash: "" }, { accountGeneration: 0 }, { billingRevision: 0 },
    { extraCharges: undefined }, { allowUnknownRemaining: "true" }, { model: "" },
  ])("다른 요청 또는 누락된 확인 정보로 실행하지 않는다 %j", async change => {
    override = change;
    await expect(prepare()).rejects.toThrow("확인 정보");
    expect(bridge).toHaveBeenCalledTimes(1);
  });

  it("UTF-8 48,000바이트를 그대로 보내고 초과분을 잘라서 재시도하지 않는다", async () => {
    const full = "가".repeat(16000);
    await expect(prepare(full + "a")).rejects.toThrow("48,000");
    await expect(run(await prepare(full), full)).resolves.toBe("합성 응답");
    expect(requests).toHaveLength(2);
    expect(requests[1].body.prompt).toBe(full);
  });

  it("처음 확인한 본문이나 설정이 변경되면 전송하지 않는다", async () => {
    const status = await prepare();
    await expect(run({ ...status })).rejects.toThrow("다시 확인");
    await expect(run(status, prompt + "다른 자료")).rejects.toThrow("다시 확인");
    const next = await prepare();
    await terminalAiConfig(provider, { workingDirectory: "", executablePath: "", model: "changed" });
    await expect(run(next)).rejects.toThrow("다시 확인");
    expect(requests.map(entry => entry.route)).toEqual(["/ai/status", "/ai/status", "/ai/config"]);
  });

  it("새 비용 확인으로 대체된 이전 요청은 브리지로 본문을 전송하지 않는다", async () => {
    const first = await prepare();
    const next = await prepare();
    await expect(run(first)).rejects.toThrow("다시 확인");
    await expect(run(next)).resolves.toBe("합성 응답");
    expect(requests.map(entry => entry.route)).toEqual(["/ai/status", "/ai/status", "/ai/chat"]);
    expect(requests[2].body.requestId).toBe(next.requestId);
  });

  it("최초 확인 후 120초가 지난 요청은 본문을 보내지 않는다", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(10000);
    try {
      const status = await prepare();
      clock.mockReturnValue(130000);
      await expect(run(status)).rejects.toThrow("다시 확인");
      expect(requests.map(entry => entry.route)).toEqual(["/ai/status"]);
    } finally { clock.mockRestore(); }
  });

  it("재연결과 전송 전 취소는 업무 입력을 보내지 않는다", async () => {
    const status = await prepare();
    disconnect = pair(1);
    await expect(run(status)).rejects.toThrow("다시 확인");
    await expect(run(await prepare(), prompt, false, AbortSignal.abort())).rejects.toThrow("취소");
    expect(requests.map(entry => entry.route)).toEqual(["/ai/status", "/ai/status"]);
  });

  it.each(["abort", "disconnect"])("전송 직후 %s 시 기존 요청만 취소하고 늦은 응답을 버린다", async action => {
    const status = await prepare();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    bridge.mockImplementationOnce(async () => {
      await pending;
      return Response.json({ requestId: status.requestId, provider, answer: "늦은 답변", configuredModel: model });
    });
    const controller = new AbortController();
    const attempt = run(status, prompt, false, controller.signal);
    await vi.waitFor(() => expect(bridge).toHaveBeenCalledTimes(2));
    if (action === "disconnect") { disconnect = pair(1); }
    controller.abort();
    release();
    await expect(attempt).rejects.toThrow("취소");
    expect(requests[1]).toEqual({ route: "/ai/cancel", body: { requestId: status.requestId } });
    expect(bridge).toHaveBeenCalledTimes(3);
    expect(terminalAiStatus(provider)).toBeNull();
  });

  it("실제 로컬 HTTP 브리지와 모의 CLI를 연결해 과금 확인 전후의 표준 입력을 대조한다", async () => {
    const loadDesktop = createRequire(import.meta.url);
    const { createBridge } = loadDesktop("../../../desktop/bridge.cjs");
    const { createCliAi } = loadDesktop("../../../desktop/cli-ai.cjs");
    const inputs: string[] = [];
    let verified = false;
    const cliAi = createCliAi({
      defaultDirectory: tmpdir(), env: {}, resolve: () => process.execPath, settings: { claude_cli: { model } },
      readWorkBilling: () => verified ? {
        billingMode: "subscription", apiKeyOverride: false, extraCharges: "blocked", remaining: "available",
        accountGeneration: 1, billingRevision: 1, modelAllowed: true,
      } : undefined,
      spawnProcess: (_file: string, args: string[]) => {
        const child = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        });
        let input = "";
        child.stdin.setEncoding("utf8").on("data", part => { input += part; });
        child.stdin.once("end", () => {
          if (args[0] === "auth") {
            child.stdout.end(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "mock@example.invalid" }));
          } else {
            inputs.push(input);
            child.stdout.end(JSON.stringify({ result: "모의 CLI 결과", model: "mock-response" }));
          }
          child.emit("close", 0);
        });
        return child;
      },
    });
    const origin = "http://localhost:3000";
    const desktop = createBridge({ origin, port: 0, cliAi });
    try {
      const endpoint = "http://127.0.0.1:" + await desktop.listen();
      const paired = await fetchLocal(endpoint + "/pair", {
        method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ code: desktop.code }),
      }).then(reply => reply.json());
      expect(paired.workInputVersion).toBe(1);
      disconnect = registerTerminalAi(paired.token, paired.terminalAi, paired.workInputVersion);
      vi.stubGlobal("fetch", (url: string, options: RequestInit) => {
        const target = new URL(url);
        expect(target.origin).toBe("http://127.0.0.1:47381");
        return fetchLocal(endpoint + target.pathname, { ...options, headers: { ...options.headers, Origin: origin } });
      });
      const check = () => prepareLocalDraft("claude_cli", randomUUID(), prompt);
      await expect(run(await check())).rejects.toThrow("추가 과금");
      expect(inputs).toEqual([]);
      verified = true;
      await expect(run(await check())).resolves.toBe("모의 CLI 결과");
      expect(inputs).toEqual([prompt]);
    } finally { await desktop.close(); }
  });

  it("설정 모델 불일치와 네트워크 오류 후 재시도나 서버 대체가 없다", async () => {
    const status = await prepare();
    bridge.mockResolvedValueOnce(Response.json({ requestId: status.requestId, provider, answer: "답변", configuredModel: "changed" }));
    await expect(run(status)).rejects.toThrow("다시 확인");
    const next = await prepare();
    bridge.mockRejectedValueOnce(new Error("합성 네트워크 오류"));
    await expect(run(next)).rejects.toThrow("연결할 수 없습니다");
    await expect(run(next)).rejects.toThrow("다시 확인");
    expect(bridge).toHaveBeenCalledTimes(4);
  });
});
