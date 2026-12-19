import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/copilot/route";
import * as browser from "../ai/chromeCanaryAi";
import * as conversation from "../ai/conversation";
import * as copilot from "../ai/copilotService";
import * as desktop from "../ai/desktopAi";
import * as rules from "../ai/fallbackEngine";
import * as gemini from "../ai/gemini";
import * as knowledge from "../knowledge/search";
import { prepareWorkInput } from "./provider";

vi.mock("server-only", () => ({}));
vi.mock("../auth/identity", () => ({ resolveIdentity: async () => ({ id: "synthetic-owner" }) }));

const endpoint = "https://example.invalid/v1/chat/completions";
const otherTask = { id: "unrelated-task", source: "manual", title: "OTHER_TASK_TITLE", content: "OTHER_TASK_PRIVATE",
  aiPolicy: "cloud_allowed", privacyScope: "cloud_private", created_at: "2026-12-14T00:00:00Z" };
const talk = { question: "안녕, 오늘은 커피 얘기를 해요.", history: [{ role: "user" as const, text: "TALK_HISTORY" }] };
const work = {
  operation: "revise_document" as const, prompt: "WORK_PROMPT", selection: "WORK_SELECTION",
  references: [{ id: "WORK_SOURCE_ID", revision: 4, text: "WORK_EXCERPT" }],
  items: [otherTask], history: talk.history, companion: "TALK_COMPANION", memory: "WORK_MEMORY",
};
const calls: { channel: string; body: string }[] = [];
let status: number;
let disconnect: () => void;

beforeEach(() => {
  calls.length = 0;
  status = 200;
  vi.stubEnv("COPILOT_AI_PROVIDER", "kanana");
  vi.stubEnv("COMPANION_CONVERSATION_MODE", "on");
  vi.stubEnv("DISABLE_COMPANION_CONVERSATION", "false");
  vi.stubEnv("KANANA_API_URL", endpoint);
  vi.stubEnv("KANANA_API_KEY", randomBytes(32).toString("base64url"));
  for (const key of ["KANANA_MODEL", "KANANA_MAX_INPUT_BYTES", "KANANA_MAX_OUTPUT_TOKENS", "KANANA_TIMEOUT_MS"]) {
    vi.stubEnv(key, "");
  }
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    const channel = url === endpoint ? "kanana" : url.endsWith("/ai/chat") ? "cli" : "unexpected";
    const body = String(options.body);
    calls.push({ channel, body });
    if (channel === "cli") {
      const { requestId, provider } = JSON.parse(body);
      return Response.json({ requestId, provider, answer: "합성 터미널 응답" });
    }
    if (channel !== "kanana" || status !== 200) { return new Response(null, { status: status === 200 ? 500 : status }); }
    return Response.json({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "합성 응답" } }] });
  });
  disconnect = desktop.registerTerminalAi(randomBytes(32).toString("hex"), true);
  vi.spyOn(copilot, "generateCopilotReply");
  vi.spyOn(desktop, "askTerminalAi");
  vi.spyOn(browser, "runChromeCanaryPrompt");
  vi.spyOn(conversation, "conversationFallback");
  vi.spyOn(rules, "copilotBriefing");
  vi.spyOn(knowledge, "searchKnowledge");
  vi.spyOn(gemini, "askCopilot").mockRejectedValue(new Error("Unexpected cross-provider request"));
});

afterEach(() => {
  disconnect();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function userPayload(index: number) {
  const { messages, tools } = JSON.parse(calls[index].body);
  expect(tools).toBeUndefined();
  expect(messages).toHaveLength(2);
  return JSON.parse(messages[1].content);
}

describe("업무와 일반 대화의 입력 분리", () => {
  it.each([200, 503])("일반 대화와 로컬 대체 응답에 업무 자료를 넣지 않는다 (HTTP %i)", async code => {
    await prepareWorkInput(work).send();
    status = code;
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await POST(new NextRequest("https://example.invalid/api/copilot", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...talk, explicitMode: "talk", conversationEnabled: true, items: [otherTask, {
        ...otherTask, id: "board", attributes: { workCanvas: { cards: [{ body: work.selection }] } },
      }], memory: work.memory }),
    }));
    expect(response.status).toBe(200);
    const reply = await response.json();
    expect(reply).toMatchObject({ mode: "social", ai_fallback: code === 503, providerUsed: code === 503 ? "local_rules" : "kanana" });
    expect(calls.map(call => call.channel)).toEqual(["kanana", "kanana"]);
    expect(userPayload(0)).toEqual({ prompt: work.prompt, selection: work.selection, references: [work.references[0].text] });
    expect(calls[0].body).not.toMatch(/OTHER_TASK|TALK_|WORK_MEMORY|WORK_SOURCE_ID/);
    expect(userPayload(1)).toEqual({ ...talk, work: [], companion: "" });
    expect(copilot.generateCopilotReply).toHaveBeenCalledTimes(1);
    expect(vi.mocked(copilot.generateCopilotReply).mock.calls[0][1]).toEqual([]);
    expect(conversation.conversationFallback).toHaveBeenCalledTimes(code === 503 ? 1 : 0);
    const fallback = vi.mocked(conversation.conversationFallback).mock.calls;
    if (code === 503) { expect(fallback[0]).toEqual([talk.question, "social", undefined]); }
    expect(JSON.stringify([calls[1], reply, fallback, warnings.mock.calls])).not.toMatch(/WORK_|OTHER_TASK/);
    expect(knowledge.searchKnowledge).not.toHaveBeenCalled();
    expect(rules.copilotBriefing).not.toHaveBeenCalled();
    expect(desktop.askTerminalAi).not.toHaveBeenCalled();
  });

  it.each(["codex_cli", "claude_cli"] as const)("일반 대화를 위해 선택한 %s의 전송 직전 입력에는 업무 자료가 없다", async provider => {
    await prepareWorkInput(work).send();
    const prompt = desktop.buildTerminalAiPrompt(talk.question, { aiProvider: provider }, talk.history, "talk");
    await desktop.askTerminalAi(provider, prompt);
    expect(calls.map(call => call.channel)).toEqual(["kanana", "cli"]);
    expect(JSON.parse(calls[1].body)).toMatchObject({ provider, prompt });
    expect(prompt).toContain(talk.question);
    expect(prompt).toContain(talk.history[0].text);
    expect(calls[1].body).not.toMatch(/WORK_|OTHER_TASK/);
  });

  it("새 문서의 전송 오류가 나도 일반 대화·CLI·다른 모델로 요청을 넘기지 않는다", async () => {
    vi.stubEnv("COPILOT_AI_PROVIDER", "gemini");
    status = 503;
    const request = { operation: "create_document" as const, prompt: work.prompt, references: work.references,
      title: otherTask.title, items: [otherTask], history: talk.history, memory: work.memory };
    await expect(prepareWorkInput(request).send()).rejects.toMatchObject({ code: "PROVIDER_UNKNOWN", unknownOutcome: true });
    expect(calls.map(call => call.channel)).toEqual(["kanana"]);
    expect(userPayload(0)).toEqual({ prompt: work.prompt, references: [work.references[0].text] });
    expect(calls[0].body).not.toMatch(/OTHER_TASK|TALK_|WORK_MEMORY|WORK_SELECTION|WORK_SOURCE_ID/);
    for (const path of [copilot.generateCopilotReply, desktop.askTerminalAi, browser.runChromeCanaryPrompt,
      conversation.conversationFallback, rules.copilotBriefing, knowledge.searchKnowledge, gemini.askCopilot]) {
      expect(path).not.toHaveBeenCalled();
    }
  });

  it.each([200, 429, 503])("업무 호출에서 일반 대화·CLI·검색·브라우저 AI·대체 응답을 사용하지 않는다 (HTTP %i)", async code => {
    vi.stubEnv("COPILOT_AI_PROVIDER", "gemini");
    status = code;
    const { send } = prepareWorkInput(work);
    if (code === 200) { await expect(send()).resolves.toBe("합성 응답"); }
    else { await expect(send()).rejects.toMatchObject({ code: code === 429 ? "PROVIDER_BUSY" : "PROVIDER_UNKNOWN" }); }
    vi.stubEnv("KANANA_API_URL", "");
    expect(() => prepareWorkInput(work)).toThrow(expect.objectContaining({ code: "PROVIDER_UNAVAILABLE" }));
    expect(calls.map(call => call.channel)).toEqual(["kanana"]);
    expect(calls[0].body).not.toMatch(/OTHER_TASK|TALK_|WORK_MEMORY|WORK_SOURCE_ID/);
    for (const path of [copilot.generateCopilotReply, desktop.askTerminalAi, browser.runChromeCanaryPrompt,
      conversation.conversationFallback, rules.copilotBriefing, knowledge.searchKnowledge, gemini.askCopilot]) {
      expect(path).not.toHaveBeenCalled();
    }
  });
});

describe("확정 결정과 작성·검토 갈래 분리", () => {
  it.each([200, 503])("작성·검토용 기억과 부모 초안을 대화·대체 답변·터미널에 전달하지 않는다 (HTTP %i)", async code => {
    const decisions = [{ id: "WORK_DECISION_ID", revision: 1, text: "WORK_DECISION" }];
    const summary = { id: "WORK_SUMMARY_ID", revision: 3, text: "WORK_SUMMARY" };
    const parent = { id: "WORK_PARENT_ID", revision: 1, text: "WORK_PARENT" };
    const common = { prompt: work.prompt, references: work.references, decisions, memory: work.memory, history: work.history };
    await prepareWorkInput({ ...common, operation: "create_document", summary }).send();
    await prepareWorkInput({ ...common, operation: "review", parent }).send();
    expect(userPayload(0)).toEqual({ prompt: work.prompt, decisions: [decisions[0].text], references: [work.references[0].text], summary: summary.text });
    expect(userPayload(1)).toEqual({ prompt: work.prompt, parent: parent.text, decisions: [{ id: "D1", text: decisions[0].text }],
      references: [{ id: "R1", text: work.references[0].text }] });
    expect(calls[0].body).not.toMatch(/WORK_PARENT|WORK_MEMORY|_ID|TALK_|OTHER_TASK/);
    expect(calls[1].body).not.toMatch(/WORK_SUMMARY|WORK_MEMORY|_ID|TALK_|OTHER_TASK/);
    status = code;
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    if (code === 503) {
      await expect(prepareWorkInput({ ...common, operation: "review", parent }).send()).rejects.toMatchObject({ code: "PROVIDER_UNKNOWN" });
    }
    for (const path of [copilot.generateCopilotReply, desktop.askTerminalAi, browser.runChromeCanaryPrompt,
      conversation.conversationFallback, rules.copilotBriefing, knowledge.searchKnowledge, gemini.askCopilot]) {
      expect(path).not.toHaveBeenCalled();
    }
    const sent = calls.length;
    const response = await POST(new NextRequest("https://example.invalid/api/copilot", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...talk, explicitMode: "talk", conversationEnabled: true, items: [otherTask],
        memory: work.memory, decisions, parent, summary }),
    }));
    expect(response.status).toBe(200);
    const reply = await response.json();
    expect(reply).toMatchObject({ mode: "social", ai_fallback: code === 503 });
    expect(userPayload(sent)).toEqual({ ...talk, work: [], companion: "" });
    const cli = desktop.buildTerminalAiPrompt(talk.question, { aiProvider: "codex_cli" }, talk.history, "talk");
    await desktop.askTerminalAi("codex_cli", cli);
    expect(calls.slice(sent).map(call => call.channel)).toEqual(["kanana", "cli"]);
    expect(JSON.stringify([calls.slice(sent), reply, warnings.mock.calls, vi.mocked(conversation.conversationFallback).mock.calls]))
      .not.toMatch(/WORK_|OTHER_TASK/);
  });
});
