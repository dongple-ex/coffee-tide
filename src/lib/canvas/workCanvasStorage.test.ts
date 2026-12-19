import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadManualState, manualItemsStorageKey, persistManualState } from "@/app/hooks/useManualItems";
import { loadCanvasDocsFromLS, loadLegacyCanvasDocsFromLS, saveCanvasDocsToLS } from "../ai/canvasAi";
import { LS_MANUAL } from "../localStore";
import type { UnifiedData } from "../types/unified";
import { createBoardItem } from "./workCanvas";
import type { CanvasDocument } from "./types";

const doc: CanvasDocument = {
  id: "same-id", title: "같은 제목", type: "doc", content: "첫 본문\r\n",
  createdAt: "2026-12-14T04:00:00Z", updatedAt: "2026-12-14T04:00:00Z",
};
const data = new Map<string, string>();
const write = vi.fn((key: string, value: string) => { data.set(key, value); });

beforeEach(() => {
  data.clear();
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: write,
    removeItem: (key: string) => data.delete(key),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("계정별 캔버스 문서", () => {
  it("동일한 문서 ID라도 계정과 게스트의 선택 및 본문을 분리한다", () => {
    saveCanvasDocsToLS([doc], doc.id, "guest");
    saveCanvasDocsToLS([{ ...doc, content: "계정 A" }], doc.id, "A");
    expect(loadCanvasDocsFromLS("B")).toEqual({ docs: [], activeId: null });
    expect(loadCanvasDocsFromLS("A").docs[0].content).toBe("계정 A");
    expect(loadCanvasDocsFromLS()).toEqual({ docs: [doc], activeId: doc.id });
  });

  it("출처 불명 캐시는 게스트나 로그인한 계정의 문서로 가져오지 않는다", () => {
    data.set("ct_canvas_documents", JSON.stringify([doc]));
    data.set("ct_active_canvas_id", doc.id);
    expect(loadCanvasDocsFromLS("A").docs).toEqual([]);
    expect(loadCanvasDocsFromLS().docs).toEqual([]);
    saveCanvasDocsToLS([], null, "A");
    expect(data.get("ct_canvas_documents")).toEqual(JSON.stringify([doc]));
    expect(data.get("ct_active_canvas_id")).toEqual(doc.id);
  });
});

describe("문서 캐시 복구", () => {
  it("명시적으로 이전 저장본을 확인해도 계정 캐시를 수정하지 않는다", () => {
    data.set("ct_canvas_documents", JSON.stringify([doc]));
    data.set("ct_active_canvas_id", doc.id);
    expect(loadLegacyCanvasDocsFromLS()).toEqual({ docs: [doc], activeId: doc.id });
    expect(write).not.toHaveBeenCalled();
  });

  it("저장 용량이 부족하면 마지막 성공한 문서와 선택을 유지한다", () => {
    expect(saveCanvasDocsToLS([doc], doc.id, "A")).toBe(true);
    write.mockImplementationOnce(() => { throw new DOMException("Quota exceeded", "QuotaExceededError"); });
    expect(saveCanvasDocsToLS([], null, "A")).toBe(false);
    expect(loadCanvasDocsFromLS("A")).toEqual({ docs: [doc], activeId: doc.id });
  });

  it.each(["{", "null", '{"docs":[{}]}', JSON.stringify({ docs: [doc, doc] })])(
    "손상되거나 모호한 기기 자료를 빈 목록으로 덮어쓰지 않는다 (%#)", (value) => {
      data.set("ct_canvas_documents:A", value);
      expect(loadCanvasDocsFromLS("A").error).toBeTruthy();
      expect(saveCanvasDocsToLS([], null, "A")).toBe(false);
      expect(data.get("ct_canvas_documents:A")).toBe(value);
    }
  );

  it("같은 목록에서 중복 ID나 존재하지 않는 활성 문서를 거부한다", () => {
    expect(saveCanvasDocsToLS([doc, doc], doc.id, "A")).toBe(false);
    expect(saveCanvasDocsToLS([doc], "missing", "A")).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });
});

function item(id: string, content = id): UnifiedData {
  return { id, source: "manual", title: "공통 제목", content, created_at: doc.createdAt, author: { name: "나" }, url: "" };
}

describe("게스트 수동 항목과 계정 보존", () => {
  const guestKey = manualItemsStorageKey("guest");
  const userKey = manualItemsStorageKey("A");
  const task = item("guest-task");
  const board = createBoardItem(task, [task]);
  const guestConflict = item("both", "게스트");
  const account = item("both", "계정");
  const transferable = item("standalone");

  it("동일 ID의 계정 내용을 유지하고 보드와 해당 업무는 게스트만 읽는다", () => {
    data.set(userKey, JSON.stringify([account]));
    data.set(guestKey, JSON.stringify([task, board, transferable, guestConflict]));
    const guest = loadManualState("guest");
    const signedIn = loadManualState("A", guest);
    expect(signedIn.items).toEqual([account, transferable]);
    expect(persistManualState(signedIn)).toBe(true);
    expect(loadManualState("guest").items).toEqual([task, board, guestConflict]);
    expect(loadManualState("A").items).toEqual([account, transferable]);
    const other = loadManualState("B", signedIn);
    expect(other.items).toEqual([]);
    expect(other.epoch).toBeGreaterThan(signedIn.epoch);
  });

  it("게스트 저장본을 확인하고 로그인하기 전에 중복과 손상된 보드를 분리한다", () => {
    const unknown = { ...board, attributes: { workCanvas: { schema: 2, taskId: task.id } } };
    const rows = [task, unknown, transferable, transferable];
    data.set(guestKey, JSON.stringify(rows));
    expect(loadManualState("A", loadManualState("guest")).items).toEqual([]);
    expect(loadManualState("guest").items).toEqual(rows);
  });

  it("게스트 자료를 옮긴 뒤 기기 쓰기가 실패하면 원본과 계정 항목이 남는다", () => {
    data.set(userKey, JSON.stringify([account]));
    data.set(guestKey, JSON.stringify([task, board, transferable]));
    const state = loadManualState("A", loadManualState("guest"));
    write.mockImplementationOnce(() => { throw new Error("storage denied"); });
    expect(persistManualState(state)).toBe(false);
    expect(loadManualState("A").items).toEqual([account]);
    expect(loadManualState("guest").items).toEqual([task, board, transferable]);
  });

  it("계정 저장 중 다른 탭에서 바뀐 게스트 항목과 새로 연결된 보드를 남긴다", () => {
    data.set(guestKey, JSON.stringify([task, transferable]));
    const state = loadManualState("A", loadManualState("guest"));
    const changed = [task, board, { ...transferable, title: "다른 탭" }];
    data.set(guestKey, JSON.stringify(changed));
    expect(persistManualState(state)).toBe(true);
    expect(loadManualState("guest").items).toEqual(changed);
  });

  it("잘못된 기존 수동 항목은 수정하지 않는다", () => {
    data.set(userKey, "[null]");
    const state = loadManualState("A");
    expect(state.error).toBeTruthy();
    expect(persistManualState(state)).toBe(false);
    expect(data.get(userKey)).toBe("[null]");
  });

  it("이전 저장소를 게스트로 읽을 때 기기 저장 실패로 원본을 잃지 않는다", () => {
    data.set(LS_MANUAL, JSON.stringify([task, board]));
    const state = loadManualState("guest");
    expect(state.items).toEqual([task, board]);
    write.mockImplementationOnce(() => { throw new Error("quota"); });
    expect(persistManualState(state)).toBe(false);
    expect(data.get(LS_MANUAL)).toEqual(JSON.stringify([task, board]));
  });
});
