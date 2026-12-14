import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareWorkInput, workProviderReady, WorkProviderError, type WorkInput } from "./provider";

vi.mock("server-only", () => ({}));

const endpoint = "https://example.invalid/v1/chat/completions";
const model = "kakaocorp/kanana-2-1.3b-instruct";
const key = randomBytes(32).toString("base64url");
const answer = "12월 22일";
const success = { choices: [{ finish_reason: "stop", message: { role: "assistant", content: answer } }] };
const input = (): Extract<WorkInput, { operation: "revise_document" }> => ({
  operation: "revise_document", prompt: "  날짜를 고쳐 줘.\r\n", selection: "📦 12월 20일 ",
  references: [
    { id: "원본B", revision: 2, text: "공백과 줄바꿈 유지\r\n" },
    { id: "원본A", revision: 7, text: "납품일은 12월 22일입니다." },
  ],
});
let requestCount: number;
let authorized: boolean;
let wire: string;
let respond: () => Response | Promise<Response>;

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("KANANA_API_URL", endpoint);
  vi.stubEnv("KANANA_API_KEY", key);
  for (const entry of ["KANANA_MODEL", "KANANA_TIMEOUT_MS", "KANANA_MAX_OUTPUT_TOKENS", "KANANA_MAX_INPUT_BYTES"]) {
    vi.stubEnv(entry, "");
  }
  requestCount = 0;
  authorized = false;
  wire = "";
  respond = () => Response.json(success);
  vi.stubGlobal("fetch", async (url: URL | string, request: RequestInit) => {
    requestCount++;
    const headers = new Headers(request.headers);
    authorized = String(url) === endpoint && request.method === "POST" && request.redirect === "error" &&
      request.cache === "no-store" && request.signal instanceof AbortSignal &&
      headers.get("Authorization") === "Bearer " + key && headers.get("Content-Type") === "application/json" &&
      Array.from(headers).length === 2;
    wire = String(request.body);
    return respond();
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("업무용 카나나 실행기", () => {
  it("승인된 발췌만 고정하고 전송 내역의 순서와 UTF-8 바이트가 실제 요청에 일치한다", async () => {
    const original = input();
    const privateValue = randomBytes(16).toString("hex");
    const untrusted = {
      ...input(), userId: privateValue, taskId: privateValue, role: privateValue, operationId: privateValue,
      tools: [privateValue], history: [privateValue], companion: privateValue, title: privateValue,
      references: input().references.map(ref => ({ ...ref, url: privateValue, title: privateValue, source: privateValue })),
    };
    const { delivery, send } = prepareWorkInput(untrusted);
    expect(requestCount).toBe(0);
    expect(workProviderReady()).toBe(true);
    expect(Object.isFrozen(delivery.references)).toBe(true);
    untrusted.references[0].text = privateValue;
    untrusted.selection = privateValue;
    vi.stubEnv("KANANA_API_URL", "https://other.invalid/v1/chat/completions");
    await expect(send()).resolves.toBe(answer);
    expect(requestCount).toBe(1);
    expect(authorized).toBe(true);
    expect(delivery).toEqual({
      provider: "kanana", model, bytes: Buffer.byteLength(wire), selectionBytes: Buffer.byteLength(original.selection),
      references: [{ id: "원본A", revision: 7, truncated: false }, { id: "원본B", revision: 2, truncated: false }],
    });
    expect(wire.includes(privateValue) || wire.includes(key) || wire.includes("원본A") || wire.includes("원본B")).toBe(false);
    expect(JSON.stringify(delivery).includes(original.selection)).toBe(false);
    const { messages, ...params } = JSON.parse(wire);
    expect(params).toEqual({ model, stream: false, max_tokens: 256, temperature: 0.2 });
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe("system");
    expect(messages[1].role).toBe("user");
    expect(JSON.parse(messages[1].content)).toEqual({
      prompt: original.prompt, selection: original.selection, references: original.references.map(r => r.text).reverse(),
    });
  });

  it.each([0, 1])("새 문서의 입력에는 직접 요청과 사용자가 고른 발췌 %i개만 들어간다", async count => {
    const privateText = randomBytes(12).toString("hex");
    const refs = [{ id: privateText, revision: 4, text: "납품일은 22일입니다.", title: privateText }].slice(0, count);
    const request = {
      operation: "create_document" as const, prompt: "  안내문을 작성해 주세요.\r\n", references: refs,
      taskId: privateText, title: privateText, history: [privateText], body: privateText, tools: [privateText],
    };
    const { delivery, send } = prepareWorkInput(request);
    expect(requestCount).toBe(0);
    expect(delivery.selectionBytes).toBe(0);
    expect(delivery.references).toEqual(refs.map(({ id, revision }) => ({ id, revision, truncated: false })));
    await expect(send()).resolves.toBe(answer);
    await expect(send()).rejects.toMatchObject({ code: "ALREADY_SENT" });
    expect(requestCount).toBe(1);
    expect(authorized).toBe(true);
    expect(delivery.bytes).toBe(Buffer.byteLength(wire));
    expect(wire.includes(privateText) || wire.includes("selection") || wire.includes(key)).toBe(false);
    const { messages, ...params } = JSON.parse(wire);
    expect(params).toEqual({ model, stream: false, max_tokens: 256, temperature: 0.2 });
    expect(messages.map((entry: { role: string }) => entry.role)).toEqual(["system", "user"]);
    expect(JSON.parse(messages[1].content)).toEqual({ prompt: request.prompt, references: refs.map(ref => ref.text) });
  });

  it("새 문서에 선택 구간이나 원본을 섞은 요청과 입력 한도 초과를 전송 전에 차단한다", () => {
    const request = { operation: "create_document" as const, prompt: "안내문 작성", references: [] };
    for (const patch of [{ selection: "본문" }, { selection: "" }, { selection: null }, { origin: {} }, { target: {} }]) {
      expect(() => prepareWorkInput({ ...request, ...patch } as WorkInput)).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
    }
    vi.stubEnv("KANANA_MAX_INPUT_BYTES", "2048");
    const bytes = prepareWorkInput(request).delivery.bytes;
    const prompt = request.prompt + "a".repeat(2048 - bytes);
    expect(prepareWorkInput({ ...request, prompt }).delivery.bytes).toBe(2048);
    expect(() => prepareWorkInput({ ...request, prompt: prompt + "!" })).toThrow(expect.objectContaining({ code: "INPUT_TOO_LARGE" }));
    expect(requestCount).toBe(0);
  });

  it("전송 함수를 동시에 실행하고 다시 호출해도 실제 전송은 한 번이다", async () => {
    const { send } = prepareWorkInput({ ...input(), references: [] });
    const first = send();
    await expect(send()).rejects.toMatchObject({ code: "ALREADY_SENT" });
    await expect(first).resolves.toBe(answer);
    await expect(send()).rejects.toMatchObject({ code: "ALREADY_SENT" });
    expect(requestCount).toBe(1);
    expect(JSON.parse(JSON.parse(wire).messages[1].content).references).toEqual([]);
  });

  it.each([
    ["KANANA_API_URL", ""], ["KANANA_API_URL", "http://example.invalid/v1/chat/completions"],
    ["KANANA_API_URL", endpoint + "?x"], ["KANANA_API_URL", endpoint + "#"],
    ["KANANA_API_URL", "https://example.invalid/v1/other"], ["KANANA_API_URL", "https://user@example.invalid/v1/chat/completions"],
    ["KANANA_API_URL", "https://example.invalid/extra/../v1/chat/completions"],
    ["KANANA_API_KEY", ""], ["KANANA_API_KEY", "a\nb"], ["KANANA_MODEL", "other-model"],
    ["KANANA_TIMEOUT_MS", "999"], ["KANANA_TIMEOUT_MS", "180001"], ["KANANA_MAX_OUTPUT_TOKENS", "31"],
    ["KANANA_MAX_OUTPUT_TOKENS", "257"], ["KANANA_MAX_INPUT_BYTES", "2047"], ["KANANA_MAX_INPUT_BYTES", "16001"],
  ])("설정이 잘못되면 준비 단계에서 차단한다 (%#)", (name, value) => {
    vi.stubEnv(name, value);
    expect(workProviderReady()).toBe(false);
    expect(() => prepareWorkInput(input())).toThrow(expect.objectContaining({ code: "PROVIDER_UNAVAILABLE" }));
    expect(requestCount).toBe(0);
  });

  it("개발 PC에서만 로컬 HTTP를 허용한다", () => {
    vi.stubEnv("KANANA_API_URL", "http://127.0.0.1:8080/v1/chat/completions");
    expect(workProviderReady()).toBe(true);
    vi.stubEnv("VERCEL", "1");
    expect(workProviderReady()).toBe(false);
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(workProviderReady()).toBe(false);
    expect(requestCount).toBe(0);
  });

  it("참고 자료 수와 직렬화 직후 바이트 한도를 각각 넘기면 자동 생략 없이 보류한다", () => {
    vi.stubEnv("KANANA_MAX_INPUT_BYTES", "2048");
    const references = Array.from({ length: 8 }, (_, index) => ({ id: String(index), revision: 2, text: "자료\t" }));
    const request = { ...input(), references };
    const initial = prepareWorkInput(request).delivery;
    const exact = { ...request, prompt: request.prompt + "a".repeat(2048 - initial.bytes) };
    const prepared = prepareWorkInput(exact);
    expect(prepared.delivery.bytes).toBe(2048);
    expect(prepared.delivery.references).toHaveLength(8);
    for (const item of [
      { ...exact, prompt: exact.prompt + "a" }, { ...request, selection: "가".repeat(683) },
      { ...request, references: [...references, { id: "9", revision: 1, text: "자료" }] },
    ]) {
      expect(() => prepareWorkInput(item)).toThrow(expect.objectContaining({ code: "INPUT_TOO_LARGE" }));
    }
    expect(requestCount).toBe(0);
  });

  it("승인되지 않은 동작, 중복 원본, 유효하지 않은 개정과 선택은 전송하지 않는다", () => {
    const sample = input();
    const ref = sample.references[0];
    for (const patch of [
      { operation: "other" }, { prompt: " " }, { selection: "" }, { selection: "\ud800" }, { prompt: "a\0b" },
      { selection: 3 }, { references: null }, { references: [null] },
      { references: [ref, { ...ref, revision: 4 }] },
      ...[{ id: "" }, { id: "a".repeat(241) }, { id: "a\rb" }, { text: " " }, { revision: 0 }, { revision: 1.5 }]
        .map(values => ({ references: [{ ...ref, ...values }] })),
    ]) {
      expect(() => prepareWorkInput({ ...sample, ...patch } as WorkInput)).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
    }
    expect(requestCount).toBe(0);
  });

  it.each([
    [400, "PROVIDER_REJECTED", false], [429, "PROVIDER_BUSY", false],
    [408, "PROVIDER_UNKNOWN", true], [500, "PROVIDER_UNKNOWN", true], [504, "PROVIDER_UNKNOWN", true],
  ] as const)("HTTP %s를 원문 유출이나 자동 재시도 없이 처리한다", async (status, code, unknownOutcome) => {
    respond = () => new Response("민감한 서버 메시지", { status });
    const { send } = prepareWorkInput(input());
    await expect(send()).rejects.toMatchObject({ code, unknownOutcome });
    await expect(send()).rejects.toMatchObject({ code: "ALREADY_SENT" });
    expect(requestCount).toBe(1);
  });

  it("전송 중 대기 시간 초과 또는 응답 스트림이 끊기면 결과 미확인으로 두고 오류 본문을 숨긴다", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failure = vi.spyOn(console, "error").mockImplementation(() => {});
    const marker = randomBytes(24).toString("base64url");
    for (const response of [
      () => { throw new DOMException(marker, "TimeoutError"); },
      () => { throw new Error(marker); },
      () => new Response(new ReadableStream({ start(controller) { controller.error(new Error(marker)); } })),
    ]) {
      respond = response;
      const { send } = prepareWorkInput(input());
      const error = await send().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(WorkProviderError);
      expect(error).toMatchObject({ code: "PROVIDER_UNKNOWN", unknownOutcome: true });
      expect(String(error).includes(marker)).toBe(false);
      await expect(send()).rejects.toMatchObject({ code: "ALREADY_SENT" });
    }
    expect(requestCount).toBe(3);
    expect(warning.mock.calls.length + failure.mock.calls.length).toBe(0);
  });

  it("도구 호출, 중간 추론, 잘린 응답, 다른 모델과 해석할 수 없는 출력은 제안으로 쓰지 않는다", async () => {
    const choice = success.choices[0];
    const message = choice.message;
    const invalid = [
      null, {}, { choices: [] }, { choices: [choice, choice] }, { ...success, model: "other" },
      { choices: [{ ...choice, finish_reason: "length" }] },
      { choices: [{ ...choice, finish_reason: "tool_calls" }] },
      ...[{ content: " " }, { content: 12 }, { content: "응답\ud800" }, { role: "tool" },
        { content: "<think>중간 추론</think>최종" }, { tool_calls: [{}] }, { function_call: {} }]
        .map(values => ({ choices: [{ ...choice, message: { ...message, ...values } }] })),
    ];
    for (const json of invalid) {
      respond = () => Response.json(json);
      await expect(prepareWorkInput(input()).send()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    }
    for (const body of ["{", null, new Uint8Array([255, 254])]) {
      respond = () => new Response(body);
      await expect(prepareWorkInput(input()).send()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    }
    expect(requestCount).toBe(invalid.length + 3);
  });

  it("분할 스트림의 64KiB 응답까지 읽고 1바이트라도 초과하면 거절한다", async () => {
    const text = "  선택 문구\r\n";
    const payload = JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: text } }] });
    const exact = payload + " ".repeat(65_536 - Buffer.byteLength(payload));
    const stream = (body: string) => new Response(new ReadableStream({
      start(controller) {
        const buffer = new TextEncoder().encode(body);
        controller.enqueue(buffer.slice(0, 67));
        controller.enqueue(buffer.slice(67));
        controller.close();
      },
    }));
    respond = () => stream(exact);
    await expect(prepareWorkInput(input()).send()).resolves.toBe(text);
    respond = () => stream(exact + " ");
    await expect(prepareWorkInput(input()).send()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    expect(requestCount).toBe(2);
  });
});
