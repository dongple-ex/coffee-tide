import { afterEach, describe, expect, it, vi } from "vitest";
import { createBoardItem, readBoard, addWorkCard, withBoard } from "@/lib/canvas/workCanvas";
import { clearWorkDraft, saveWorkDraft } from "@/lib/canvas/workDrafts";
import type { CanvasDocument } from "@/lib/canvas/types";
import type { WorkBindings } from "@/lib/canvas/workCommit";
import type { WorkspaceItem } from "@/lib/data/contracts";
import { useWorkEditorSession, workEntry, type WorkSession } from "./useWorkEditorSession";

const rendered = vi.hoisted(() => vi.fn());
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof import("react")>(),
  useCallback: (fn: unknown) => fn,
  useLayoutEffect: (fn: () => void) => fn(),
  useEffect: vi.fn(),
  useRef: (current: unknown) => ({ current }),
  useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, rendered],
}));
vi.mock("@/lib/ai/canvasAi", () => ({ loadCanvasDocsFromLS: () => ({ docs: [] }) }));
vi.mock("@/lib/canvas/workDrafts", () => ({
  clearWorkDraft: vi.fn(), listWorkDrafts: async () => [], isWorkReviewed: async () => false,
  saveWorkDraft: vi.fn(async input => ({ ...input, savedAt: new Date().toISOString() })),
}));

const now = "2026-12-14T00:00:00.000Z";
const task = { id: "task", title: "업무", content: "", source: "manual" as const, author: { name: "U" }, created_at: now, url: "" };
const document: CanvasDocument = { id: "doc", title: "문서", content: "원문", type: "doc", createdAt: now, updatedAt: now };

function view(): WorkSession["view"] { return rendered.mock.calls.at(-1)?.[0]; }
async function open(isNew = false) {
  const parent = createBoardItem(task, []);
  const board = addWorkCard(readBoard(parent)!, { id: "card", kind: "document", title: document.title, document });
  let remote = { ...withBoard(parent, board), version: 2 };
  const network = vi.fn(async () => Response.json({ item: remote, links: [
    ...isNew ? [] : [{ boardItemId: remote.id, cardId: "card", taskId: task.id, title: task.title, archived: false }],
  ] }));
  vi.stubGlobal("fetch", network);
  vi.stubGlobal("navigator", { onLine: true });
  const sync = vi.fn<NonNullable<WorkBindings["syncBoard"]>>(async (base, next, queued) => {
    queued();
    remote = { ...next, version: base.version + 1 };
    return { status: "applied", serverItem: remote };
  });
  const bindings: WorkBindings = {
    ownerScope: "A", enabled: true, tasks: [task], items: [remote], syncBoard: sync,
    onSave(_, next) { bindings.items = [next]; },
    onConfirmed(_, next) { bindings.items = [next]; },
    acceptServerBoard: async () => true,
  };
  function Probe() { return useWorkEditorSession(workEntry("A", remote, isNew ? undefined : board.cards[0]), bindings); }
  const hook = Probe();
  await vi.waitFor(() => expect(view()?.phase).toBe("ready"));
  network.mockClear();
  return {
    hook, sync, network, bindings, edit: (content: string) => hook.modify({ ...document, content }),
    accepted(item: WorkspaceItem) { remote = { ...item, version: 3 }; },
    content: () => readBoard(remote)?.cards[0].document?.content,
  };
}
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("편집 세션의 순번과 대기 중인 입력", () => {
  it("선행 저장을 기다리던 여러 저장 호출 중 최신 입력을 한 번만 보낸다", async () => {
    const { edit, sync, hook, content, network } = await open();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const send = sync.getMockImplementation()!;
    sync.mockImplementationOnce(async (...args) => { await gate; return send(...args); });
    edit("첫째");
    const first = hook.save();
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
    edit("마지막");
    const rest = [hook.save(), hook.save(), hook.save()];
    await vi.waitFor(() => expect(view().deviceSeq).toBe(2));
    release();
    await Promise.all([first, ...rest]);
    expect(network).toHaveBeenCalledTimes(2);
    expect(sync).toHaveBeenCalledTimes(2);
    expect(saveWorkDraft).toHaveBeenCalledTimes(2);
    expect(view().baseVersion).toBe(4);
    expect(clearWorkDraft).toHaveBeenCalledWith(expect.anything(), expect.any(String), 1, {
      version: 3, document: expect.objectContaining({ content: "첫째" }),
    });
    expect(content()).toBe("마지막");
  });

  it.each([true, false])("대기 중인 자신의 입력과 새 편집을 순서대로 확인한다, 선반영 %s", async delivered => {
    const { edit, sync, hook, accepted, content } = await open();
    sync.mockImplementationOnce(async (_, next, queued) => {
      queued();
      if (delivered) { accepted(next); }
      return { status: "queued" };
    });
    edit("첫째");
    await hook.save();
    expect(view().phase).toBe("queued");
    edit("둘째");
    await hook.save();
    expect(view().phase).toBe("applied");
    expect(view().baseVersion).toBe(4);
    expect(content()).toBe("둘째");
    if (!delivered) { expect(sync.mock.calls[1][1]).toEqual(sync.mock.calls[0][1]); }
  });

  it("다른 창의 편집을 내 대기 입력으로 처리하지 않는다", async () => {
    const { edit, sync, hook, bindings } = await open();
    sync.mockImplementationOnce(async () => ({ status: "queued" }));
    edit("먼저");
    await hook.save();
    const local = bindings.items[0] as WorkspaceItem;
    const other = addWorkCard(readBoard(local)!, { id: "other", kind: "note", title: "다른 창" });
    bindings.items = [withBoard(local, other)];
    edit("내 입력");
    await hook.save();
    expect(view().phase).toBe("comparison");
    expect(sync).toHaveBeenCalledTimes(1);
    expect(clearWorkDraft).not.toHaveBeenCalled();
  });

  it("빈 새 문서 정리 중 들어온 입력은 자동 저장 대상이다", async () => {
    const { hook } = await open(true);
    let release!: () => void;
    vi.mocked(clearWorkDraft).mockReturnValueOnce(new Promise<void>(resolve => { release = resolve; }));
    hook.modify({ ...view().document, content: " " });
    const saving = hook.save();
    await vi.waitFor(() => expect(clearWorkDraft).toHaveBeenCalledTimes(1));
    hook.modify({ ...view().document, content: "추가 입력" });
    release();
    expect(await saving).toBe(false);
    expect(view().phase).toBe("editing");
    await hook.save();
    expect(view().phase).toBe("applied");
    expect(view().base?.content).toBe("추가 입력");
  });

  it("원문으로 되돌린 경우 오프라인에서도 대기 상태와 복구 초안이 남지 않는다", async () => {
    const { edit, network, hook } = await open();
    vi.stubGlobal("navigator", { onLine: false });
    edit("입력");
    edit(document.content);
    await hook.save();
    expect(view().phase).toBe("ready");
    expect(network).not.toHaveBeenCalled();
    expect(clearWorkDraft).toHaveBeenCalledTimes(1);
  });
});
