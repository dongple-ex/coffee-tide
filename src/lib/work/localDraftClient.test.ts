import { afterEach, describe, expect, it, vi } from "vitest";
import { createBoardItem, readBoard, addWorkCard, withBoard } from "@/lib/canvas/workCanvas";
import type { WorkBindings } from "@/lib/canvas/workCommit";
import { byteLength, workHash } from "./client";
import { checkResultAccess, checkResultReadAccess, draftApprovalHash, draftSources, localPrompt, localResult, saveLocalResult, verifyLocalInput, type LocalInput } from "./localDraftClient";
import { listWorkDrafts, type WorkDraft } from "@/lib/canvas/workDrafts";

vi.mock("@/lib/canvas/workDrafts", () => ({ listWorkDrafts: vi.fn(async () => []) }));
afterEach(() => { vi.unstubAllGlobals(); vi.mocked(listWorkDrafts).mockResolvedValue([]); });

function setup() {
  const task = { id: "A", title: "업무", content: "미선택 업무 내용", source: "manual" as const,
    author: { name: "U" }, created_at: new Date().toISOString(), url: "" };
  const item = createBoardItem(task, []);
  const note = { kind: "note" as const, id: "private", title: "메모", body: "비공개 메모" };
  let remote = { ...withBoard(item, addWorkCard(readBoard(item)!, note)), version: 3 };
  const input: LocalInput = {
    owner: "O", taskId: task.id, boardItemId: item.id, version: 3, question: "새 초안 작성",
    agent: { agentId: "writer", agentRevision: 1, bindingRevision: 2, policyVersion: 1, sourceIds: ["source"],
      available: false, executor: "kanana", pcAvailable: true },
    excerpts: [{ id: "source", revision: 2, excerptId: crypto.randomUUID(), title: "미선택 제목",
      preview: "자료", start: 1, end: 3 }],
  };
  const state = { expired: false, freshId: crypto.randomUUID(), oldServer: false, lostAck: false, queued: false, revoked: false, stale: false, offline: false, sharedDocumentId: "", editedDocumentId: "" };
  const sync = vi.fn<NonNullable<WorkBindings["syncBoard"]>>(async (base, next) => {
    if (state.queued) { return { status: "queued" }; }
    remote = { ...next, version: base.version + 1 };
    if (state.lostAck) { return { status: "queued" }; }
    return { status: "applied", serverItem: remote };
  });
  const bindings: WorkBindings = { ownerScope: input.owner, enabled: true, tasks: [task], items: [remote],
    onSave: (_, next) => { bindings.items = [next]; }, onConfirmed: (_, next) => { bindings.items = [next]; },
    acceptServerBoard: async () => true, syncBoard: sync };
  const current = () => bindings;
  const signal = new AbortController().signal;
  const id = crypto.randomUUID();
  const fetch = vi.fn(async (path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (path === "/api/sync/board") {
      const links = readBoard(remote)!.cards.filter(c => c.document?.id === body.documentId)
        .map(c => ({ taskId: task.id, boardItemId: item.id, cardId: c.id }));
      if (body.documentId === state.sharedDocumentId) { links.push({ taskId: "B", boardItemId: "other", cardId: "shared" }); }
      const snapshot = structuredClone(remote);
      if (body.documentId === state.editedDocumentId) {
        const card = readBoard(snapshot)!.cards.find(c => c.document?.id === body.documentId)!;
        card.document!.content = "다른 기기의 편집";
        snapshot.version++;
      }
      return Response.json({ item: snapshot, links }, { status: state.offline ? 503 : 200 });
    }
    expect(path).toBe("/api/work-excerpts/preview");
    if (state.revoked) { return Response.json({ code: "PERMISSION_DENIED", error: "권한 철회" }, { status: 403 }); }
    if (body.sourceId) { return Response.json({ excerptId: state.freshId, preview: state.stale ? "교체" : "자료" }); }
    if (state.expired && body.selectedRefs?.[0]?.excerptId !== state.freshId) {
      return Response.json({ code: "EXPIRED", error: "만료" }, { status: 410 });
    }
    if (body.boardVersion !== remote.version) {
      return Response.json({ code: "REVISION_CHANGED", error: "보드 변경" }, { status: 409 });
    }
    return Response.json({ workInputVersion: 1, cardSaveVersion: state.oldServer ? undefined : body.cardSaveVersion,
      references: [{ id: "source", revision: 2, text: state.stale ? "교체" : "자료" }] });
  });
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("fetch", fetch);
  return { state, sync, bindings, current, input, id, signal, fetch, remote: () => remote,
    save: (value = localResult(input, id, "A1 본문")) => saveLocalResult(value, current, signal) };
}

describe("PC 단건 작성과 업무 캔버스 저장", () => {
  it("같은 탭에서 첫 응답을 저장한 후 선택 범위와 발췌만 쓰고 원문·다른 업무·일반 대화를 제외한다", async () => {
    const { input, id, save, current, signal, remote, fetch, sync } = setup();
    const first = localResult(input, id, "선택한 문장\r\n제외한 문장");
    const before = draftSources(remote(), input, input.agent, [], first);
    expect(before).toEqual([]);
    await save(first);
    const [source] = draftSources(remote(), input, input.agent, [], first);
    expect(source.document.content).toBe(first.change.draft.content);
    const follow = { ...input, question: "납기 변경", version: 4, selection: { source, range: { start: 0, end: 6 } },
      history: ["다른 업무", "일반 대화"] };
    const nextId = crypto.randomUUID();
    const prompt = await verifyLocalInput(follow, nextId, current, signal);
    expect(prompt).toContain("선택한 문장");
    expect(prompt).toContain('"자료"');
    expect(prompt).not.toMatch(/제외한 문장|미선택|다른 업무|비공개 메모|일반 대화/);
    expect(JSON.stringify(fetch.mock.calls)).not.toMatch(/선택한 문장|제외한 문장|납기 변경/);
    const next = localResult(follow, nextId, "A2 본문");
    await save(next);
    await save(next);
    expect(readBoard(remote())!.cards.map(c => c.document?.content)).toEqual([undefined, first.change.draft.content, "A2 본문"]);
    expect(sync).toHaveBeenCalledTimes(2);
    expect(remote().aiPolicy).toBe("disabled");
  });

  async function followUp() {
    const fixture = setup();
    const { input, id, save, remote, current, signal } = fixture;
    const first = localResult(input, id, "A1 본문");
    await save(first);
    const [source] = draftSources(remote(), input, input.agent, [], first);
    const next = { ...input, version: 4, selection: { source, range: { start: 0, end: source.document.content.length } } };
    const requestId = crypto.randomUUID();
    await verifyLocalInput(next, requestId, current, signal);
    return { ...fixture, source, second: localResult(next, requestId, "A2 본문") };
  }

  it.each(["shared", "edited", "revoked", "stale"])("A2 전송 후 A1 변경(%s)은 보류 결과 열기와 저장을 모두 거절한다", async change => {
    const { state, source, second, save, current, signal, sync, remote } = await followUp();
    if (change === "shared") { state.sharedDocumentId = source.document.id; }
    if (change === "edited") { state.editedDocumentId = source.document.id; }
    if (change === "revoked") { state.revoked = true; }
    if (change === "stale") { state.stale = true; }
    await expect(checkResultAccess(second, current, signal)).rejects.toMatchObject({ status: 403 });
    await expect(checkResultReadAccess(second, current, signal)).rejects.toMatchObject({ status: 403 });
    await expect(save(second)).rejects.toMatchObject({ status: 403 });
    expect(sync).toHaveBeenCalledTimes(1);
    expect(readBoard(remote())!.cards.filter(card => card.document)).toHaveLength(1);
  });

  it("A1 연결 확인이 끊기면 전송 결과를 유지하고 연결 복구 후 A2 한 장만 저장한다", async () => {
    const { state, second, save, current, signal, sync, remote } = await followUp();
    state.offline = true;
    await expect(checkResultAccess(second, current, signal)).rejects.toMatchObject({ retryable: true });
    await expect(save(second)).rejects.toMatchObject({ retryable: true });
    expect(sync).toHaveBeenCalledTimes(1);
    state.offline = false;
    await save(second);
    await save(second);
    expect(sync).toHaveBeenCalledTimes(2);
    expect(readBoard(remote())!.cards.filter(card => card.document)).toHaveLength(2);
  });

  it("A1이 그대로이고 보드만 바뀌면 현재 판의 접근 권한을 확인해 읽기만 허용한다", async () => {
    const { second, remote, current, signal, save, sync, fetch } = await followUp();
    remote().version++;
    await expect(save(second)).rejects.toMatchObject({ code: "REVISION_CHANGED" });
    await expect(checkResultReadAccess(second, current, signal)).resolves.toBeUndefined();
    expect(JSON.parse(String(fetch.mock.calls.at(-1)![1].body)).boardVersion).toBe(5);
    expect(second.input.version).toBe(4);
    expect(second.change.baseVersion).toBe(4);
    await expect(save(second)).rejects.toMatchObject({ code: "REVISION_CHANGED" });
    expect(sync).toHaveBeenCalledTimes(1);
    expect(readBoard(remote())!.cards.filter(card => card.document)).toHaveLength(1);
  });

  it("최신 판에서 철회한 권한과 바뀐 원본은 읽기 전용에서도 거부한다", async () => {
    const { state, source, second, remote, current, signal, sync } = await followUp();
    remote().version++;
    state.revoked = true;
    await expect(checkResultReadAccess(second, current, signal)).rejects.toMatchObject({ status: 403 });
    state.revoked = false;
    state.editedDocumentId = source.document.id;
    await expect(checkResultReadAccess(second, current, signal)).rejects.toMatchObject({ status: 403 });
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("선택한 초안이 없어도 다른 계정은 보류한 답변을 열 수 없다", async () => {
    const { input, id, bindings, current, signal, sync } = setup();
    const pending = localResult(input, id, "저장하지 못한 응답");
    bindings.ownerScope = "other";
    await expect(checkResultReadAccess(pending, current, signal)).rejects.toMatchObject({ status: 403 });
    expect(sync).not.toHaveBeenCalled();
  });

  it("같은 문장이라도 승인한 원본 위치와 담당 판본, 계정 또는 결제 세대가 다르면 다시 확인한다", async () => {
    const { second, source } = await followUp();
    const raw = { ...source, local: undefined, document: { ...source.document, content: "납기 납기" } };
    const input = { ...second.input, selection: { source: raw, range: { start: 0, end: 2 } } };
    const other = { ...input, selection: { source: raw, range: { start: 3, end: 5 } } };
    expect(localPrompt(input)).toBe(localPrompt(other));
    const approval = { provider: "codex_cli" as const, requestId: second.requestId, executionHash: await workHash(localPrompt(input)),
      accountGeneration: 1, billingRevision: 2, model: "example" };
    const hash = await draftApprovalHash(input, approval);
    expect(await draftApprovalHash(structuredClone(input), approval)).toBe(hash);
    expect(await draftApprovalHash(other, approval)).not.toBe(hash);
    expect(await draftApprovalHash({ ...input, agent: { ...input.agent, bindingRevision: 7 } }, approval)).not.toBe(hash);
    expect(await draftApprovalHash(input, { ...approval, accountGeneration: 2 })).not.toBe(hash);
    expect(await draftApprovalHash(input, { ...approval, billingRevision: 3 })).not.toBe(hash);
  });

  it("PC 결과가 서버에서 확정되지 않은 동안 기기 카드와 자동 재전송을 만들지 않는다", async () => {
    const { state, second, save, current, signal, bindings, remote, sync } = await followUp();
    bindings.onSave = vi.fn();
    state.queued = true;
    await expect(save(second)).rejects.toThrow("동기화 대기");
    expect(bindings.onSave).not.toHaveBeenCalled();
    expect(sync.mock.calls.at(-1)?.[3]).toEqual(expect.any(Function));
    expect(bindings.items).toEqual([remote()]);
    state.revoked = true;
    await expect(checkResultAccess(second, current, signal)).rejects.toMatchObject({ status: 403 });
    expect(readBoard(remote())!.cards.filter(card => card.document)).toHaveLength(1);
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403, 404, 410])("서버 보드 조회 %s는 보류 중인 본문을 폐기하는 오류다", async status => {
    const { second, current, signal, fetch } = await followUp();
    fetch.mockResolvedValueOnce(Response.json({}, { status }));
    await expect(checkResultAccess(second, current, signal)).rejects.toMatchObject({ status, retryable: false });
  });

  it.each(["link", "task", "source", "revision", "unsaved"])("기기에서 %s 변경 후 A1 전송과 A2 저장을 보류한다", async reason => {
    const { second, current, bindings, source, signal, sync, save, remote } = await followUp();
    if (reason === "link") {
      bindings.items = [...bindings.items, { ...structuredClone(remote()), id: "additional-board" }];
    } else if (reason === "task") {
      const restricted = { ...bindings.tasks[0], aiPolicy: "disabled" };
      bindings.tasks = [restricted];
    } else if (reason === "unsaved") {
      vi.mocked(listWorkDrafts).mockResolvedValue([{ document: { ...source.document, content: "미저장 변경" } } as WorkDraft]);
    } else {
      const reference = { ...bindings.tasks[0], id: "source", content: " 자료",
        itemType: "note", aiPolicy: reason === "source" ? "local_only" : "cloud_allowed", version: reason === "revision" ? 7 : 2 };
      bindings.items = [...bindings.items, reference];
    }
    await expect(verifyLocalInput(second.input, second.requestId, current, signal)).rejects.toThrow();
    await expect(save(second)).rejects.toThrow();
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("서버 저장 직전에 권한이 철회되면 PC 본문은 기기에 남지 않는다", async () => {
    const { current, input, id, bindings, signal, fetch, remote, sync } = setup();
    const result = localResult(input, id, "PC 결과");
    sync.mockImplementationOnce(async (_base, _next, _queued, write) => {
      expect(write).toBeTypeOf("function");
      fetch.mockResolvedValueOnce(Response.json({ code: "SOURCE_FORBIDDEN", error: "권한 철회" }, { status: 403 }));
      return { status: "applied", serverItem: await write!() };
    });
    await expect(saveLocalResult(result, current, signal)).rejects.toMatchObject({ status: 403 });
    expect(fetch.mock.calls.at(-1)?.[0]).toBe("/api/work-drafts/card");
    expect(bindings.items).toEqual([remote()]);
    expect(String(fetch.mock.calls.at(-1)?.[1].body)).not.toMatch(/미선택|새 초안 작성|비공개 메모/);
  });

  it("서버 저장 대기 상태에서 동일 결과로 다시 저장하고 카드를 중복 생성하지 않는다", async () => {
    const { input, id, state, save, remote } = setup();
    const result = localResult(input, id, "저장 재시도");
    state.queued = true;
    await expect(save(result)).rejects.toThrow("동기화 대기");
    state.queued = false;
    await save(result);
    expect(readBoard(remote())!.cards.filter(c => c.document)).toHaveLength(1);
  });

  it("구버전 서버가 카드 저장 준비를 확인하지 않으면 승인 전에 중단한다", async () => {
    const { state, input, id, current, signal, sync } = setup();
    state.oldServer = true;
    await expect(verifyLocalInput(input, id, current, signal)).rejects.toThrow("저장 기능");
    expect(sync).not.toHaveBeenCalled();
  });

  it("발췌가 만료되면 확인된 카드만 같은 근거로 재조회하고 저장과 전송을 반복하지 않는다", async () => {
    const { input, id, state, save, sync, current, signal, fetch } = setup();
    const result = localResult(input, id, "저장 확인");
    state.lostAck = true;
    await expect(save(result)).rejects.toThrow("동기화 대기");
    state.expired = true;
    await save(result);
    const calls = fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
    expect(calls.filter(body => body.sourceId)).toEqual([{ taskId: "A", boardItemId: input.boardItemId,
      agentId: "writer", sourceId: "source", sourceRevision: 2, start: 1, end: 3 }]);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(input.excerpts[0].excerptId).not.toBe(state.freshId);
    state.stale = true;
    await expect(checkResultReadAccess(result, current, signal)).rejects.toMatchObject({ code: "EVIDENCE_CHANGED" });
    state.revoked = true;
    await expect(save(result)).rejects.toThrow("권한 철회");
  });

  it("서버에 없는 카드의 만료된 발췌는 갱신하지 않는다", async () => {
    const { state, save, sync, fetch } = setup();
    state.expired = true;
    await expect(save()).rejects.toMatchObject({ status: 410 });
    expect(sync).not.toHaveBeenCalled();
    expect(fetch.mock.calls.some(([, init]) => JSON.parse(String(init.body)).sourceId)).toBe(false);
  });

  it("서버가 저장했지만 확인 응답이 끊기면 같은 카드를 확인하고 쓰기 요청을 반복하지 않는다", async () => {
    const { input, id, state, save, remote, sync } = setup();
    const result = localResult(input, id, "저장 확인");
    state.lostAck = true;
    await expect(save(result)).rejects.toThrow("동기화 대기");
    state.lostAck = false;
    await save(result);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(readBoard(remote())!.cards.filter(c => c.document)).toHaveLength(1);
  });

  it("응답 후 권한이 철회되면 새 카드를 저장하지 않는다", async () => {
    const { state, save, sync, remote } = setup();
    state.revoked = true;
    await expect(save()).rejects.toThrow(/권한/);
    expect(sync).not.toHaveBeenCalled();
    expect(readBoard(remote())!.cards).toHaveLength(1);
  });

  it.each(["owner", "source", "offline", "board", "disabled"])("전송 전 %s 변경 시 거부한다", async change => {
    const { bindings, state, input, id, current, signal } = setup();
    if (change === "owner") { bindings.ownerScope = "B"; }
    if (change === "source") { state.stale = true; }
    if (change === "offline") { state.offline = true; }
    if (change === "board") { input.version++; }
    if (change === "disabled") { input.agent.pcAvailable = false; }
    await expect(verifyLocalInput(input, id, current, signal)).rejects.toThrow();
  });

  it("원본 근거나 담당이 바뀐 PC 초안은 이어 쓰지 않는다", async () => {
    const { input, id, save, remote } = setup();
    const first = localResult(input, id, "초안");
    await save(first);
    const [source] = draftSources(remote(), input, input.agent, [], first);
    expect(draftSources(remote(), input, { ...input.agent, agentRevision: 2 }, [], first)).toEqual([]);
    expect(draftSources(remote(), { ...input, owner: "B" }, input.agent, [], first)).toEqual([]);
    const edited = structuredClone(remote());
    readBoard(edited)!.cards.find(c => c.id === first.change.target.cardId)!.document!.content = "수정한 문서";
    expect(draftSources(edited, input, input.agent, [], first)).toEqual([]);
    const replaced = [{ ...input.excerpts[0], preview: "대체" }];
    expect(() => localPrompt({ ...input, version: 4, excerpts: replaced, selection: { source, range: { start: 0, end: 2 } } })).toThrow();
    expect(() => localPrompt({ ...input, version: 4, excerpts: [], selection: { source, range: { start: 0, end: 2 } } })).toThrow("근거");
  });

  it("한글과 JSON 직렬화를 포함한 최종 바이트로 한도를 검사한다", async () => {
    const { input, id, save, remote } = setup();
    const first = localResult(input, id, "문장");
    await save(first);
    const [origin] = draftSources(remote(), input, input.agent, [], first);
    const compose = (content: string) => localPrompt({ ...input, version: 4, selection: {
      source: { ...origin, local: undefined, document: { ...origin.document, content } }, range: { start: 0, end: content.length } } });
    const fill = "문장\n" + "x".repeat(48_000 - byteLength(compose("문장\n")));
    expect(byteLength(compose(fill))).toBe(48_000);
    expect(await workHash(compose(fill))).toHaveLength(64);
    expect(() => compose(fill + "x")).toThrow("48,000");
    expect(() => localPrompt({ ...input, question: "한".repeat(667) })).toThrow("요청문");
  });
});
