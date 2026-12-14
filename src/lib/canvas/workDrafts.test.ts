import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasDocument } from "./types";
import {
  archiveWorkDocument, clearWorkDraft, isWorkReviewed, listWorkArchives, listWorkDrafts,
  purgeWorkData, saveWorkDraft, setWorkReviewed,
} from "./workDrafts";
import { documentHash, type WorkTarget } from "./workEditor";

const target: WorkTarget = { ownerScope: "A", taskId: "T", boardItemId: "P", cardId: "C", documentId: "D" };
const document: CanvasDocument = {
  id: "D", title: "원문", type: "doc", content: "본문\r\n",
  createdAt: "2026-12-14T04:00:00Z", updatedAt: "2026-12-14T04:00:00Z",
};
const input = {
  ...target, writerId: "tab", localSeq: 1, baseVersion: 1, documentHash: "f".repeat(64), document, isNew: false,
};

beforeEach(() => { vi.stubGlobal("indexedDB", undefined); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("초안의 대상과 순번", () => {
  it.each(["ownerScope", "taskId", "boardItemId", "cardId", "documentId", "writerId"])(
    "빈 %s로 쓰거나 정리하지 않는다", async (field) => {
      const item = { ...input, [field]: " " };
      await expect(saveWorkDraft(item)).rejects.toThrow("식별자");
      await expect(clearWorkDraft(item, item.writerId, 1)).rejects.toThrow("식별자");
    }
  );

  it.each([{ localSeq: 0 }, { localSeq: Number.NaN }, { localSeq: 1.5 }, { baseVersion: 0 },
    { baseVersion: -1, isNew: true }, { documentHash: "" }, { documentHash: "A".repeat(64) }])(
    "잘못된 편집 순번이나 기준값을 거부한다 (%#)", async (change) => {
      await expect(saveWorkDraft({ ...input, ...change })).rejects.toThrow("기준 버전");
    }
  );

  it("편집 대상을 바꿔 저장하거나 보관하지 않는다", async () => {
    const wrong = { ...document, id: "other" };
    await expect(saveWorkDraft({ ...input, document: wrong })).rejects.toThrow("편집 대상");
    await expect(saveWorkDraft({ ...input, baseDocument: wrong })).rejects.toThrow("편집 대상");
    await expect(archiveWorkDocument(target, wrong)).rejects.toThrow("편집 대상");
  });

  it("기준 지문이 원문과 다르면 이전 초안을 덮어쓰지 않는다", async () => {
    const documentHashBefore = await documentHash({ ...document, content: "본문\n" });
    await expect(saveWorkDraft({ ...input, baseDocument: document, documentHash: documentHashBefore }))
      .rejects.toThrow("기준 원문");
  });

  it("검토 표시와 삭제에서 잘못된 지문, 범위, 순번을 거부한다", async () => {
    await expect(setWorkReviewed(target, "wrong")).rejects.toThrow("기준 지문");
    await expect(purgeWorkData("", "T")).rejects.toThrow("식별자");
    await expect(purgeWorkData("A", "")).rejects.toThrow("식별자");
    await expect(clearWorkDraft(target, "tab", -1)).rejects.toThrow("순번");
    await expect(clearWorkDraft(target, "tab", Number.MAX_SAFE_INTEGER + 1)).rejects.toThrow("순번");
  });

  it("IndexedDB 없이 복구본을 비었다고 보고하거나 쓰기 성공을 알리지 않는다", async () => {
    const hash = await documentHash(document);
    const writes = [
      saveWorkDraft({ ...input, baseDocument: document, documentHash: hash }),
      saveWorkDraft({ ...input, baseVersion: 0, isNew: true, documentHash: "" }),
      setWorkReviewed(target, hash), archiveWorkDocument(target, document),
      clearWorkDraft(target, "tab", 1), purgeWorkData(target.ownerScope),
    ];
    const reads = [listWorkArchives(target), listWorkDrafts(target), isWorkReviewed(target, hash)];
    await Promise.all([...reads, ...writes].map((job) => expect(job).rejects.toThrow("기기 저장소")));
  });
});
