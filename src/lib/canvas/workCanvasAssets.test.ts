import { afterEach, describe, expect, it, vi } from "vitest";
import { getIndexedDb } from "../browser/workspaceDb";
import { MAX_WORK_ASSET_BYTES } from "./workCanvas";
import { readWorkAsset, saveWorkAsset } from "./workCanvasAssets";

vi.mock("../browser/workspaceDb", () => ({ getIndexedDb: vi.fn() }));

function mockLocalAssets(abort = false) {
  const files = new Map<string, unknown>();
  const transaction = vi.fn(() => {
    const tx = {
      objectStore: (name: string) => {
        expect(name).toBe("local_assets");
        return {
          add: (record: { assetId: string }) => { files.set(record.assetId, record); },
          get: (id: string) => ({ result: files.get(id) }),
        };
      },
      oncomplete: null as null | (() => void),
      onabort: null as null | (() => void),
      error: new DOMException("기기 저장 공간 부족", "QuotaExceededError"),
    };
    setTimeout(() => {
      if (abort) { tx.onabort?.(); } else { tx.oncomplete?.(); }
    });
    return tx;
  });
  vi.mocked(getIndexedDb).mockResolvedValue({ transaction } as unknown as IDBDatabase);
  return transaction;
}

afterEach(() => { vi.resetAllMocks(); });

describe("업무 캔버스 기기 첨부", () => {
  it("보드용 메타데이터에서 원본을 제외하고 저장소를 공유해도 계정별로 읽기를 제한한다", async () => {
    const tx = mockLocalAssets();
    const original = new File(["기기 전용"], "납품.txt", { type: "text/plain" });
    const asset = await saveWorkAsset("guest", original);
    expect(asset).toEqual({
      id: expect.any(String), name: original.name, size: original.size, mimeType: original.type, storage: "local",
    });
    await expect(readWorkAsset("guest", asset.id)).resolves.toEqual(original);
    await expect(readWorkAsset("usr_a", asset.id)).resolves.toBeNull();
    await expect(readWorkAsset("guest", "missing")).resolves.toBeNull();
    expect(getIndexedDb).toHaveBeenCalledWith("usr_a");
    expect(tx).toHaveBeenCalledWith("local_assets", "readwrite");
    expect(tx).toHaveBeenCalledWith("local_assets", "readonly");
  });

  it("30MiB 경계까지 허용하고 계정과 용량을 확인한 뒤에만 저장소를 연다", async () => {
    mockLocalAssets();
    const file = new File([], "large");
    Object.defineProperty(file, "size", { value: MAX_WORK_ASSET_BYTES + 1, configurable: true });
    await expect(saveWorkAsset("guest", file)).rejects.toThrow("30MiB");
    await expect(readWorkAsset("", "id")).rejects.toThrow("계정");
    expect(getIndexedDb).not.toHaveBeenCalled();
    Object.defineProperty(file, "size", { value: MAX_WORK_ASSET_BYTES });
    await expect(saveWorkAsset("usr_b", file)).resolves.toMatchObject({ size: 30 * 1024 * 1024 });
  });

  it("기기 저장 트랜잭션이 중단되면 성공을 반환하지 않는다", async () => {
    mockLocalAssets(true);
    await expect(saveWorkAsset("usr_a", new File(["data"], "file"))).rejects.toThrow("저장 공간 부족");
    await expect(readWorkAsset("usr_b", "file")).rejects.toThrow("저장 공간 부족");
  });
});
