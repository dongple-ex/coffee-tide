import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { askCopilot, generateGeminiContent, resetGeminiCooldown } from "./gemini";
import type { UnifiedData } from "@/lib/types/unified";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("generateGeminiContent model fallback & GEMINI_MODEL override", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    resetGeminiCooldown();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("GEMINI_API_KEY", "test-api-key");
    vi.stubEnv("GEMINI_MODEL", "");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetGeminiCooldown();
  });

  it("falls back to gemini-3.5-flash-lite when gemini-flash-latest returns 503", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(
          { error: { code: 503, message: "This model is currently experiencing high demand.", status: "UNAVAILABLE" } },
          503
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({
          candidates: [{ content: { parts: [{ text: "실제 Gemini 폴백 응답입니다." }] } }],
        })
      );

    const result = await askCopilot("오늘 일정 알려줘", [], "Asia/Seoul", undefined, undefined, {
      mode: "social",
    });

    expect(result.aiUsed).toBe(true);
    expect(result.answer).toContain("실제 Gemini 폴백 응답입니다.");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/models/gemini-flash-latest:generateContent");
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/models/gemini-3.5-flash-lite:generateContent");
  });

  it("falls back to secondary models when a deprecated model returns 404", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: { code: 404, status: "NOT_FOUND" } }, 404))
      .mockResolvedValueOnce(
        jsonResponse({
          candidates: [{ content: { parts: [{ text: "대체 모델 성공" }] } }],
        })
      );

    const res = await generateGeminiContent(
      { contents: [{ parts: [{ text: "hello" }] }] },
      { model: "gemini-2.5-flash" }
    );

    expect(res.candidates?.[0]?.content?.parts?.[0]?.text).toBe("대체 모델 성공");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/models/gemini-2.5-flash:generateContent");
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/models/gemini-3.5-flash-lite:generateContent");
  });

  it("honors GEMINI_MODEL environment variable without duplicating fallback calls", async () => {
    vi.stubEnv("GEMINI_MODEL", "gemini-3.5-flash-lite");
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: { code: 503 } }, 503))
      .mockResolvedValueOnce(
        jsonResponse({
          candidates: [{ content: { parts: [{ text: "두 번째 폴백 성공" }] } }],
        })
      );

    const res = await generateGeminiContent({ contents: [{ parts: [{ text: "ping" }] }] });

    expect(res.candidates?.[0]?.content?.parts?.[0]?.text).toBe("두 번째 폴백 성공");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/models/gemini-3.5-flash-lite:generateContent");
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/models/gemini-flash-lite-latest:generateContent");
  });

  it("fails fast without model fallback on 400 invalid request or 429 quota exceeded", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { code: 400 } }, 400));
    await expect(generateGeminiContent({ contents: [] })).rejects.toThrow(/Gemini 400/);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { code: 429 } }, 429));
    await expect(generateGeminiContent({ contents: [] })).rejects.toThrow("quota exceeded");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("askCopilot retrieved evidence context", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const archiveItem = {
    id: "archive:canvas:doc-1",
    source: "local_doc",
    sourceApp: "완료 문서 아카이브",
    title: "고객 회의록 아카이브",
    content: "ARCHIVE_EXCERPT 후속 업무 3건",
    created_at: "2026-11-01T00:00:00.000Z",
    author: { name: "CoffeeTide 아카이브" },
    url: "#archive",
    category: "reference",
    status: "completed",
  } as UnifiedData;
  const unrelatedCompleted = {
    ...archiveItem,
    id: "task-done",
    source: "manual",
    title: "UNRELATED_COMPLETED 지난주 정리",
    content: "이미 끝난 일",
    category: "action_required",
  } as UnifiedData;
  const openTask = {
    ...archiveItem,
    id: "task-open",
    source: "manual",
    title: "OPEN_TASK 견적서 보내기",
    content: "고객에게 견적서 발송",
    category: "action_required",
    status: "pending",
  } as UnifiedData;

  beforeEach(() => {
    resetGeminiCooldown();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(
      jsonResponse({ candidates: [{ content: { parts: [{ text: "근거 기반 응답" }] } }] })
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("GEMINI_API_KEY", "test-api-key");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetGeminiCooldown();
  });

  function sentBody(): string {
    return fetchMock.mock.calls.map((call) => String(call[1]?.body ?? "")).join("\n");
  }

  it("sends completed items that were retrieved as evidence to Gemini", async () => {
    await askCopilot(
      "고객 회의 후속 업무 알려줘",
      [archiveItem, unrelatedCompleted, openTask],
      "Asia/Seoul",
      undefined,
      undefined,
      { evidenceItemIds: [archiveItem.id] }
    );

    const body = sentBody();
    expect(body).toContain("ARCHIVE_EXCERPT");
    expect(body).toContain("OPEN_TASK");
    expect(body).not.toContain("UNRELATED_COMPLETED");
  });

  it("keeps excluding completed items when no evidence ids are given", async () => {
    await askCopilot("고객 회의 후속 업무 알려줘", [archiveItem, openTask], "Asia/Seoul");

    const body = sentBody();
    expect(body).toContain("OPEN_TASK");
    expect(body).not.toContain("ARCHIVE_EXCERPT");
  });
});
