import { getIndexedDb } from "../browser/workspaceDb";
import { generateId } from "../ids";
import { MAX_WORK_ASSET_BYTES, type WorkAsset } from "./workCanvas";

async function assetTransaction(ownerScope: string, mode: IDBTransactionMode): Promise<IDBTransaction> {
  if (!ownerScope.trim()) { throw new Error("첨부 파일을 보관할 계정을 확인해 주세요."); }
  const db = await getIndexedDb(ownerScope);
  return db.transaction("local_assets", mode);
}

export async function saveWorkAsset(ownerScope: string, file: File): Promise<WorkAsset> {
  if (file.size > MAX_WORK_ASSET_BYTES) { throw new Error("첨부 파일은 최대 30MiB까지 보관할 수 있습니다."); }
  const asset: WorkAsset = {
    id: generateId("work-asset"), name: file.name, size: file.size, mimeType: file.type, storage: "local",
  };
  const tx = await assetTransaction(ownerScope, "readwrite");
  return new Promise((resolve, reject) => {
    tx.objectStore("local_assets").add({ assetId: asset.id, ownerScope, file });
    tx.oncomplete = () => resolve(asset);
    tx.onabort = () => reject(tx.error ?? new Error("기기 저장 공간과 첨부 파일을 확인해 주세요."));
  });
}

export async function readWorkAsset(ownerScope: string, assetId: string): Promise<File | null> {
  const tx = await assetTransaction(ownerScope, "readonly");
  return new Promise((resolve, reject) => {
    const request = tx.objectStore("local_assets").get(assetId);
    tx.oncomplete = () => {
      const record = request.result;
      resolve(record?.ownerScope === ownerScope && record.file instanceof File ? record.file : null);
    };
    tx.onabort = () => reject(tx.error ?? new Error("첨부 파일을 보관한 기기를 확인해 주세요."));
  });
}
