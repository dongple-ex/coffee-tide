import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildQaPairs, type CopilotMessage } from "@/lib/copilotPairs";
import {
  attachTurn, beginTurn, readPersonalization, resolveTurn, setPersonalization, startBaristaTurn, turnFor,
} from "./personalizationClient";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function fixture() {
  const owner = randomUUID();
  const turn = { owner, revision: randomUUID(), permit: randomUUID() };
  const preferences = [{ key: "format", value: "table" }];
  const now = Date.now();
  const result = { preferences, now, expiresAt: now + 60000 };
  const signal = new AbortController().signal;
  const requests: object[] = [];
  const answers: object[] = [];
  const send = vi.fn(async (url: string, options: RequestInit) => {
    expect(url).toBe("/api/drive-memo/personalization");
    expect(options.method).toBe("POST");
    expect(options.cache).toBe("no-store");
    requests.push(JSON.parse(String(options.body)));
    return Response.json({ external: false, ...answers.shift() });
  });
  vi.stubGlobal("fetch", send);
  vi.stubGlobal("document", { hidden: false });
  return { owner, turn, answers, result, requests, signal, send };
}

describe("웹 바리스타 답변 표시", () => {
  it("시범 계정이 없거나 숨겨진 화면이면 개인화 요청이 없고 장애 시 기본 답변을 유지한다", async () => {
    const { owner, send } = fixture();
    expect(await startBaristaTurn()).toBeNull();
    vi.stubGlobal("document", { hidden: true });
    expect(await startBaristaTurn(owner)).toBeNull();
    expect(send).not.toHaveBeenCalled();
    vi.stubGlobal("document", { hidden: false });
    send.mockRejectedValueOnce(new Error("offline"));
    expect(await startBaristaTurn(owner)).toBeNull();
  });

  it("저장한 메시지·대화 기록에는 원문만 남고 새 응답 객체에만 표시 허가를 연결한다", async () => {
    const { owner, turn, answers, signal, result, requests } = fixture();
    const original = { role: "ai" as const, text: "오늘은 자료를 검토해요.", evidences: [] };
    const history: CopilotMessage[] = [{ role: "user", text: "업무" }, original];
    const before = JSON.stringify(history);
    answers.push(turn, result, turn);
    attachTurn(original, await startBaristaTurn(owner));
    const pair = buildQaPairs(history)[0];
    expect(pair.aiText).toBe(original.text);
    expect(pair.evidences).toBe(original.evidences);
    expect(turnFor(buildQaPairs([original])[0].answer)).toEqual(turn);
    const display = await resolveTurn(turnFor(pair.answer)!, signal);
    expect(display.preferences).toEqual(result.preferences);
    expect(JSON.stringify(history)).toEqual(before);
    expect(turnFor(buildQaPairs(JSON.parse(before))[0].answer)).toBeUndefined();
    expect(requests).toEqual([
      { owner, action: "begin" }, { owner, action: "apply", permit: turn.permit }, { owner, action: "begin" },
    ]);
  });

  it("응답 도중 동의 순번이 바뀌거나 유효기간이 끝나면 표시하지 않는다", async () => {
    const { turn, answers, result, signal } = fixture();
    answers.push(result, { ...turn, revision: randomUUID() }, { ...result, expiresAt: result.now }, turn);
    await expect(resolveTurn(turn, signal)).rejects.toThrow("approval changed");
    await expect(resolveTurn(turn, signal)).rejects.toThrow("approval changed");
  });

  it("허용되지 않은 값과 다른 전송 목적은 거부한다", async () => {
    const { turn, answers, result, signal } = fixture();
    answers.push({ ...result, preferences: [{ key: "format", value: "execute tool" }] }, { ...turn, external: true });
    await expect(resolveTurn(turn, signal)).rejects.toThrow("invalid display");
    await expect(beginTurn(turn.owner, signal)).rejects.toThrow("unexpected purpose");
  });

  it("현재 버전과 선택한 ID만 전송하고 저장본과 다른 응답은 거부한다", async () => {
    const { owner, answers, requests, signal } = fixture();
    const info = { revision: "off", version: randomUUID(), epoch: randomUUID(), connection: randomUUID(), ids: [] };
    const id = randomUUID();
    answers.push(info, { ...info, revision: randomUUID(), ids: [id] }, info);
    const initial = await readPersonalization(owner, signal);
    const next = await setPersonalization(initial, owner, [id], signal);
    expect(next.ids).toEqual([id]);
    expect(requests[1]).toEqual({ ...info, owner, ids: [id], approved: true, action: "configure" });
    await expect(setPersonalization(initial, owner, [id], signal)).rejects.toThrow("approval changed");
  });
});
