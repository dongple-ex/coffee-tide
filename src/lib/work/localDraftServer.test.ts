import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/work-excerpts/preview/route";
import { documentHash } from "../canvas/workEditor";
import { defaultBinding, setAgent, sourceList } from "./agents";
import { attachDocument, documentKeys } from "./attach";
import { approvalText } from "./devicePlan";
import { claimDevice, deviceEvent, enqueueDevice } from "./deviceRuns";
import { runDetail } from "./runs";
import { grant } from "./grants";
import { fingerprint, sha, type Data } from "./protocol";
import { WorkStore } from "./store";

const mocks = vi.hoisted(() => ({ admin: vi.fn(), after: vi.fn(), rpc: vi.fn(), fetch: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: mocks.after }));
vi.mock("../supabase/server", () => ({
  requireSupabaseUser: async () => ({ ok: true, user: { id: "owner" } }),
  createAdminSupabaseClient: mocks.admin,
}));

const context = { taskId: "task", boardItemId: "board", agentId: "writer" };
const current = { ...context, boardVersion: 4, agentRevision: 2, bindingRevision: 3, policyVersion: 1, workInputVersion: 1 };
const runId = "attached-run";
const keys = documentKeys(runId);
const selected = "선택한 범위";
const origin = { id: "source", revision: 2, start: 0, end: selected.length };
const at = new Date().toISOString();
const content = "# 원래 초안\r\n변경 대상\r\n보낼 필요 없는 문단";
const start = content.indexOf("변경 대상");
const end = start + "변경 대상".length;

function fixture() {
  const doc = { id: keys.documentId, title: "초안", type: "doc" as const, content, createdAt: at, updatedAt: at };
  const card = { id: keys.cardId, kind: "document", title: "초안", body: "", x: 0, y: 0, document: doc, archived: false };
  const link = { id: "link", kind: "link", itemId: "source", title: "원본", body: "", x: 10, y: 10 };
  const canvas = { schema: 1, title: "보드 비공개", taskId: "task", createdAt: at, updatedAt: at, cards: [card, link], links: [], events: [] };
  const base = { source: "manual", version: 2, privacy_scope: "cloud_private", ai_policy: "cloud_allowed", deleted_at: null };
  const task = { ...base, id: "task", item_type: "task", content: "선택하지 않은 업무" };
  const board = { ...base, id: "board", item_type: "note", source_ref: "task", ai_policy: "disabled", version: 4, attributes: { workCanvas: canvas } };
  const source = { ...base, id: "source", item_type: "note", content: selected + " 비공개 뒷부분" };
  const agent = { agent_id: "writer", status: "active", role: "writer", executor: "kanana", revision: 2 };
  const pair = { task_id: "task", agent_id: "writer" };
  const binding = { ...pair, board_item_id: "board", revision: 3, status: "active", permissions: ["create_document"] };
  const scope = { ...context, operation: "create_document", agentRevision: 2, threadId: "server-thread",
    expectedVersions: { board: 3, binding: 3, policy: 1 }, excerpts: [{ ...origin, hash: sha(selected) }] };
  const run = { ...pair, run_id: runId, operation: scope.operation, status: "succeeded", board_item_id: "board", scope };
  const output = { run_id: runId, kind: "document", revision: 1, state: "attached", body: content, evidence: [origin],
    expires_at: new Date(Date.now() + 600_000).toISOString() };
  const receipt = { operation: "attach", target_id: runId, request_id: runId, revision: 4, fingerprint: fingerprint({ runId, revision: 1 }),
    receipt: { taskId: "task", boardItemId: "board", runId, ...keys, boardVersion: 4 } };
  const tables: Record<string, Data[]> = {
    unified_items: [task, board, source], work_agents: [agent], work_agent_bindings: [binding],
    work_agent_sources: [{ ...pair, source_id: "source", purpose: "reference", binding_revision: 3, policy_version: 1 }],
    work_agent_runs: [run], work_agent_outputs: [output], work_request_receipts: [receipt],
  };
  const db = {
    rpc: mocks.rpc,
    from(table: string) {
      let rows: Data[] = (tables[table] ?? []).map(row => ({ user_id: "owner", ...row }));
      return {
        select() { return this; }, order() { return this; },
        eq(key: string, value: unknown) { return this.match({ [key]: value }); },
        is(key: string, value: unknown) { return this.eq(key, value); },
        match(filter: Data) {
          rows = rows.filter(row => Object.entries(filter).every(([k, v]) => row[k] === v));
          return this;
        },
        contains() { rows = rows.filter(row => !!row.attributes); return this; },
        in(key: string, values: unknown[]) {
          rows = rows.filter(row => values.includes(row[key]));
          return Object.assign(this, { data: rows, error: null });
        },
        limit(n: number) { return { data: rows.slice(0, n), error: null }; },
      };
    },
  };
  mocks.admin.mockReturnValue(db);
  return { doc, card, task, source, canvas, agent, binding, run, output, receipt, tables, tx: new WorkStore("owner", db as never) };
}

async function post(body: Data, owner = "owner") {
  const response = await POST(new Request("https://example.invalid/api/work-excerpts/preview", {
    method: "POST", headers: { "Content-Type": "application/json", "x-ct-owner": owner }, body: JSON.stringify(body),
  }));
  return { status: response.status, data: await response.json() };
}

async function setup() {
  const rows = fixture();
  const { status, data } = await post({ ...context, sourceId: "source", sourceRevision: 2, start: origin.start, end: origin.end });
  expect(status).toBe(200);
  expect(data.preview).toBe(selected);
  const selectedRefs = [{ id: "source", revision: 2, excerptId: data.excerptId }];
  const draftRef = { ...keys, runId, outputRevision: 1, documentHash: await documentHash(rows.doc), start, end, selectionHash: sha("변경 대상") };
  return { ...rows, body: { ...current, selectedRefs, draftRef } };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("WORK_CANVAS_USERS", "owner");
  vi.stubEnv("WORK_CLI_USERS", "owner");
  vi.stubEnv("WORK_MEMORY_USERS", "");
  vi.stubEnv("SESSION_ENCRYPTION_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("KANANA_API_KEY", undefined);
  vi.stubGlobal("fetch", mocks.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.after).not.toHaveBeenCalled();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

async function saveCard(body: Data, owner = "owner") {
  const { POST: save } = await import("@/app/api/work-drafts/card/route");
  const response = await save(new Request("https://example.invalid/api/work-drafts/card", {
    method: "POST", headers: { "Content-Type": "application/json", "x-ct-owner": owner }, body: JSON.stringify(body),
  }));
  return { status: response.status, data: await response.json() };
}

describe("PC 결과 한 장 저장", () => {
  it("PC 전송 전에 저장 기능을 읽기 전용으로 확인하고 미설치 서버를 차단한다", async () => {
    const { body, tx } = await setup();
    const rpc = vi.fn().mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } })
      .mockResolvedValueOnce({ data: { ok: true }, error: null })
      .mockResolvedValueOnce({ data: { cardSaveVersion: 1 }, error: null });
    mocks.admin.mockReturnValue({ ...tx.db, rpc });
    const probe = { ...body, cardSaveVersion: 1 };
    expect(await post(probe)).toMatchObject({ status: 503, data: { code: "CARD_SAVE_UNAVAILABLE" } });
    expect(await post(probe)).toMatchObject({ status: 503, data: { code: "CARD_SAVE_UNAVAILABLE" } });
    expect(await post(probe)).toMatchObject({ status: 200, data: { cardSaveVersion: 1, references: [{ text: selected }] } });
    expect(await post({ ...probe, cardSaveVersion: 2 })).toMatchObject({ status: 422 });
    expect(await post(probe, "other")).toMatchObject({ status: 401 });
    expect(rpc).toHaveBeenCalledTimes(3);
    for (const call of rpc.mock.calls) {
      expect(call).toEqual(["work_commit_local_card", { p_user: "owner", p_revision: null, p_items: [], p_changes: [],
        p_board: { probe: 1 }, p_deadline: null }]);
    }
  });

  it("최신 업무 권한과 원본을 확인하고 서버 실행 생성 없이 한 장만 기록한다", async () => {
    const { body, tx, canvas } = await setup();
    const requestId = crypto.randomUUID();
    const rpc = vi.fn(async (_name: string, args: { p_board: Data; p_revision: number }) => ({
      data: { ok: true, revision: args.p_revision + 1, board: { ...tx.raw("board"), attributes: args.p_board.attributes, version: 5 } },
      error: null,
    }));
    await tx.load(["board"]);
    mocks.admin.mockReturnValue({ ...tx.db, rpc });
    const content = "새 판".repeat(10_000);
    const saved = await saveCard({ check: body, content, requestId });
    expect(saved.status).toBe(200);
    expect(saved.data.board.version).toBe(5);
    const actual = saved.data.board.attributes.workCanvas;
    expect(actual.cards.slice(0, -1)).toEqual(canvas.cards);
    expect(actual.cards.at(-1)).toMatchObject({ id: "pc-card:" + requestId, document: { id: "pc-doc:" + requestId, content } });
    expect(actual.events).toHaveLength(1);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("work_commit_local_card", expect.objectContaining({
      p_changes: [], p_user: "owner", p_board: expect.objectContaining({ version: 4, id: "board", agentId: "writer",
        agentRevision: 2, bindingRevision: 3, policyVersion: 1 }),
      p_items: expect.arrayContaining(["board", "task", "source"].map(id => expect.objectContaining({ id }))),
    }));
  });

  it("저장 직전 배정·계정·원본 변경과 임의 보드 전달을 거절한다", async () => {
    const { body, source } = await setup();
    const input = { check: body, content: "결과", requestId: crypto.randomUUID() };
    expect((await saveCard(input, "other")).status).toBe(401);
    expect((await saveCard({ ...input, board: {} })).status).toBe(422);
    expect((await saveCard({ ...input, requestId: "other" })).status).toBe(422);
    expect((await saveCard({ ...input, parent: { requestId: crypto.randomUUID() } })).status).toBe(422);
    source.ai_policy = "disabled";
    expect((await saveCard(input)).status).toBe(403);
    vi.stubEnv("WORK_CLI_USERS", "");
    expect((await saveCard(input)).status).toBe(403);
  });
});

describe("서버 실행 없이 PC에서 사용할 업무 자료 확인", () => {
  it("Kanana 연결과 별개로 기존 담당, 배정과 발췌를 사용하고 선택한 내용만 보낸다", async () => {
    const { tx, body } = await setup();
    const keysOnly = { taskId: current.taskId, boardItemId: current.boardItemId };
    expect(await defaultBinding(tx, keysOnly)).toMatchObject({ available: false, pcAvailable: true, agentId: "writer" });
    expect(await sourceList(tx, context)).toMatchObject({ items: [{ id: "source", allowed: true, assigned: true }] });
    expect(await post(body)).toEqual({ status: 200, data: {
      workInputVersion: 1, references: [{ id: "source", revision: 2, text: selected }],
      draft: { ...keys, documentHash: body.draftRef.documentHash, text: "변경 대상" },
    } });
    expect(await post({ ...current, selectedRefs: [] })).toEqual({ status: 200, data: { workInputVersion: 1, references: [] } });
    expect(await post({ ...body, draftRef: { ...body.draftRef, start: 0, end: content.length, selectionHash: sha(content) } }))
      .toMatchObject({ status: 200, data: { draft: { text: content } } });
    vi.stubEnv("WORK_CLI_USERS", undefined);
    expect(await defaultBinding(tx, keysOnly)).toMatchObject({ available: false, pcAvailable: false });
    expect(await post(body)).toMatchObject({ status: 403, data: { code: "WORK_CLI_DISABLED" } });
  });

  it("기존 서버 승인도 같은 서명으로 검증하고 범위가 변조된 발췌는 두 방식 모두 거절한다", async () => {
    const { tx, body } = await setup();
    const request = { ...context, threadId: "branch", requestId: "server", confirmed: true, operation: "create_document",
      expectedVersions: { board: 4, binding: 3, policy: 1 }, selectedRefs: body.selectedRefs };
    const save = vi.spyOn(tx, "put");
    expect(await grant(tx, request)).toMatchObject({ referenceCount: 1 });
    expect(save).toHaveBeenCalledTimes(1);
    const altered = [{ ...body.selectedRefs[0], revision: 3 }];
    await expect(grant(tx, { ...request, selectedRefs: altered })).rejects.toMatchObject({ code: "INVALID_EXCERPT" });
    expect(await post({ ...body, selectedRefs: altered })).toMatchObject({ status: 403, data: { code: "INVALID_EXCERPT" } });
  });

  it("비인증 사용자, 허용하지 않은 입력, 만료된 서명과 중복 발췌를 거절한다", async () => {
    const { body } = await setup();
    expect(await post(body, "other")).toMatchObject({ status: 401 });
    expect(await post({ ...body, prompt: "질문은 확인 서버에 보내지 않음" })).toMatchObject({ status: 422 });
    expect(await post({ ...body, workInputVersion: 2 })).toMatchObject({ status: 422 });
    expect(await post({ ...body, selectedRefs: [...body.selectedRefs, ...body.selectedRefs] })).toMatchObject({ status: 422 });
    const refs = Array.from({ length: 6 }, (_, i) => ({ ...body.selectedRefs[0], id: "ref" + i }));
    expect(await post({ ...body, selectedRefs: refs })).toMatchObject({ status: 413 });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301_000);
    expect(await post(body)).toMatchObject({ status: 410, data: { code: "EXPIRED" } });
  });

  it("이전 초안과 같은 범위로 선택한 발췌만 근거로 인정한다", async () => {
    const { body } = await setup();
    const { data } = await post({ ...context, sourceId: "source", sourceRevision: 2, start: 0, end: origin.end + 1 });
    const selectedRefs = [{ id: "source", revision: 2, excerptId: data.excerptId }];
    expect(await post({ ...body, selectedRefs })).toMatchObject({ status: 403, data: { code: "EVIDENCE_REQUIRED" } });
  });

  it("초안의 범위, 판본, 원본 근거와 연결 영수증을 대조한다", async () => {
    const { body, receipt } = await setup();
    expect(await post({ ...body, selectedRefs: [] })).toMatchObject({ status: 403, data: { code: "EVIDENCE_REQUIRED" } });
    expect(await post({ ...body, boardVersion: 3 })).toMatchObject({ status: 409 });
    for (const patch of [{ outputRevision: 2 }, { selectionHash: sha("다른 문장") }, { documentHash: sha("다른 문서") }]) {
      expect(await post({ ...body, draftRef: { ...body.draftRef, ...patch } })).toMatchObject({ status: 409 });
    }
    receipt.receipt.taskId = "other";
    expect(await post(body)).toMatchObject({ status: 409, data: { code: "DOCUMENT_CHANGED" } });
  });

  it.each([
    ["업무 비허용", "TASK_FORBIDDEN", ({ task }) => { task.ai_policy = "disabled"; }],
    ["권한 철회", "ROLE_FORBIDDEN", ({ binding }) => { binding.permissions = []; }],
    ["담당 중지", "ASSIGNMENT_INACTIVE", ({ agent }) => { agent.status = "paused"; }],
    ["배정 변경", "ASSIGNMENT_CHANGED", ({ binding }) => { binding.revision++; }],
    ["원본 변경", "SOURCE_CHANGED", ({ source }) => { source.version++; }],
    ["정책 철회", "SOURCE_FORBIDDEN", ({ source }) => { source.ai_policy = "disabled"; }],
    ["카드 편집", "DOCUMENT_CHANGED", ({ doc }) => { doc.content += "편집"; }],
    ["카드 삭제", "DOCUMENT_CHANGED", ({ canvas }) => { canvas.cards.shift(); }],
    ["카드 보관", "DOCUMENT_CHANGED", ({ card }) => { card.archived = true; }],
    ["결과 만료", "EXPIRED", ({ output }) => { output.expires_at = at; }],
    ["다른 업무", "INVALID_PARENT", ({ run }) => { run.task_id = "other"; }],
    ["근거 없는 기기 결과", "INVALID_PARENT", ({ run }) => { Object.assign(run.scope, { executionTarget: "device" }); }],
    ["이전 초안의 배정 변경", "ASSIGNMENT_CHANGED", ({ run }) => { run.scope.expectedVersions.binding++; }],
    ["근거 누락", "EVIDENCE_REQUIRED", ({ output }) => { output.evidence = []; }],
    ["기억을 사용한 초안", "EVIDENCE_REQUIRED", ({ run }) => { Object.assign(run.scope, { memoryRefs: [{ id: "private", revision: 1 }] }); }],
    ["둘 이상 보드에 연결", "DOCUMENT_SHARED", ({ tables }) => {
      tables.unified_items.push({ ...tables.unified_items[1], id: "other-board" });
    }],
  ] satisfies [string, string, (rows: ReturnType<typeof fixture>) => void][])("%s 후 미리보기에서 이전 본문을 반환하지 않는다", async (_, code, edit) => {
    const rows = await setup();
    expect((await post(rows.body)).status).toBe(200);
    edit(rows);
    const reply = await post(rows.body);
    expect(reply.data).toEqual({ code, error: expect.any(String), retryable: false });
  });
});

describe("등록 PC 접수와 실행", () => {
  async function registered() {
    const rows = await setup();
    const { tables, tx, body } = rows;
    const device = { owner: tx.owner, deviceId: crypto.randomUUID(), generation: 1 };
    tables.work_agent_devices = [{ device_id: device.deviceId, generation: device.generation, status: "active" }];
    const plan = { requestId: crypto.randomUUID(), executionHash: sha("입력"), provider: "codex_cli" as const,
      model: "demo", accountGeneration: 1, billingRevision: 2, confirmUnknownRemaining: false, bytes: 6 };
    const proof = { ...plan, approvalHash: sha(approvalText(tx.owner, device, body, plan)) };
    const input = { ...proof, executionTarget: "device", approved: true, deviceId: device.deviceId, generation: 1, check: body };
    vi.spyOn(tx, "delete").mockImplementation((table, key) => {
      tables[table] = tables[table].filter(row => !Object.entries(key).every(([name, value]) => row[name] === value));
    });
    const put = vi.spyOn(tx, "put").mockImplementation((table, value) => {
      const row: Data = { ...value };
      if (table === "work_agent_runs") { row.execution_target = "device"; }
      const key = table === "work_request_receipts" ? "request_id" : "run_id";
      tables[table] = [...(tables[table] ?? []).filter(item => item[key] !== row[key]), row];
    });
    const { runId: queued } = await enqueueDevice(tx, input, 0);
    const claim = () => claimDevice(tx, device, queued, proof, null);
    async function begin() {
      const { attemptId } = await claim();
      const send = (data: Data) => deviceEvent(tx, device, queued, attemptId, data);
      const startEvent = { kind: "start", seq: 2 };
      expect(await send(startEvent)).toMatchObject({ status: "running", launch: true });
      expect(await send(startEvent)).toMatchObject({ status: "running", launch: false });
      return send;
    }
    return { ...rows, device, proof, input, put, queued, claim, begin };
  }

  const result = { kind: "result", seq: 3, content: "이어 쓴 결과", responseModel: "demo" };

  it("같은 접수와 선점은 재사용하고 다른 승인, 세대, 실행 순서는 거부한다", async () => {
    const { tx, queued, input, proof, device, claim, begin } = await registered();
    expect(await enqueueDevice(tx, input, 1)).toMatchObject({ runId: queued, repeated: true });
    await expect(enqueueDevice(tx, { ...input, model: "other" }, 1)).rejects.toMatchObject({ code: "REQUEST_KEY_REUSED" });
    await expect(claimDevice(tx, { ...device, generation: 2 }, queued, proof, null)).rejects.toMatchObject({ code: "DEVICE_MISMATCH" });
    await expect(claimDevice(tx, device, queued, { ...proof, billingRevision: 3 }, null)).rejects.toMatchObject({ code: "APPROVAL_MISMATCH" });
    const first = await claim();
    expect(await claim()).toEqual(first);
    const send = await begin();
    await expect(send({ ...result, seq: 4 })).rejects.toMatchObject({ code: "EVENT_ORDER" });
    expect(await send(result)).toMatchObject({ status: "succeeded", launch: false });
    expect(await send(result)).toMatchObject({ status: "succeeded", launch: false });
    await expect(send({ ...result, content: "다른 결과" })).rejects.toMatchObject({ code: "EVENT_ORDER" });
  });

  it("시작 후 미확인은 다시 선점하지 않고 같은 시도의 늦은 결과만 채택한다", async () => {
    const { claim, begin } = await registered();
    const send = await begin();
    expect(await send({ kind: "unknown", seq: 3 })).toMatchObject({ status: "unknown" });
    await expect(claim()).rejects.toMatchObject({ code: "ALREADY_CLAIMED" });
    expect(await send({ ...result, seq: 4 })).toMatchObject({ status: "succeeded", launch: false });
  });

  it("실행 중 원본 열람 권한이 끝나면 결과를 폐기한다", async () => {
    const { begin, tables, output } = await registered();
    const send = await begin();
    output.state = "revoked";
    expect(await send(result)).toMatchObject({ status: "discarded", launch: false });
    expect(tables.work_agent_outputs).toHaveLength(1);
  });

  it("저장과 연결 사이에 원본이 해제되면 본문을 숨기고 수동 연결도 거부한다", async () => {
    const { begin, tx, queued, output } = await registered();
    const send = await begin();
    await send(result);
    expect((await runDetail(tx, queued)).output?.body).toBe(result.content);
    output.state = "revoked";
    expect((await runDetail(tx, queued)).output).toMatchObject({ state: "revoked", body: undefined });
    await expect(attachDocument(tx.owner, queued, { expectedStatus: "pending", outputRevision: 1 }))
      .rejects.toMatchObject({ code: "INVALID_PARENT" });
  });

  it("연결 전 원본이 변경되면 자동 연결을 보류한다", async () => {
    const { begin, tx, queued, doc } = await registered();
    const send = await begin();
    await send(result);
    doc.content += "수정됨";
    const rpc = vi.fn().mockResolvedValue({ data: { ok: true, revision: 1 }, error: null });
    mocks.admin.mockReturnValue({ ...tx.db, rpc });
    expect(await attachDocument(tx.owner, queued)).toMatchObject({ attachment: "needs_review" });
    expect(rpc).toHaveBeenCalledWith("work_commit", expect.objectContaining({ p_board: null }));
  });

  it("취소를 요청한 실행은 담당을 중지해도 취소 시각을 유지한다", async () => {
    const { begin, tables, queued, tx, put } = await registered();
    const send = await begin();
    const row = tables.work_agent_runs.find(run => run.run_id === queued)!;
    row.cancel_requested_at = new Date(Date.now() - 1000).toISOString();
    put.mockClear();
    await setAgent(tx, "writer", { name: "작성 담당", expectedRevision: 2, status: "paused" });
    expect(put.mock.calls.some(([table]) => table === "work_agent_runs")).toBe(false);
    expect(await send(result)).toMatchObject({ status: "discarded" });
  });
});
