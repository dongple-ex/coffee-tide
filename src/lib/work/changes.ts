import "server-only";
import { ensure, fingerprint, id, type Data } from "./protocol";
import type { WorkStore } from "./store";

export async function changeRequest(tx: WorkStore, operation: string, targetId: string, body: Data) {
  const key = { operation, request_id: id(body.requestId, 160) };
  const digest = fingerprint({ targetId, body });
  const prior = await tx.one("work_request_receipts", key);
  ensure(!prior || (prior.fingerprint === digest && prior.target_id === targetId),
    409, "REQUEST_KEY_REUSED", "이미 다른 변경에 사용한 요청 번호입니다.");
  return {
    prior,
    save(revision: number, receipt: Data) {
      tx.put("work_request_receipts", { ...key, fingerprint: digest, target_id: targetId, revision, receipt });
    },
  };
}
