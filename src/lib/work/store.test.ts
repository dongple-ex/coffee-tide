import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import type { WorkspaceItem } from "../data/contracts";
import { transaction } from "./store";

vi.mock("server-only", () => ({}));
vi.mock("../supabase/server", () => ({ createAdminSupabaseClient: vi.fn() }));

describe("업무 보드의 저장과 조회 충돌", () => {
  const board = { id: "board", version: 2, attributes: {} } as WorkspaceItem;
  function setup() {
    const rpc = vi.fn(async () => ({ data: { ok: false, code: "DOCUMENT_CHANGED" }, error: null }));
    const items = vi.fn(async () => ({ data: [{ id: "board", version: 2 }], error: null }));
    const db = {
      rpc, from() { return this; }, select() { return this; }, eq() { return this; },
      in: items, limit: () => ({ data: [{ revision: 3, queued_count: 0, active_run_id: null }], error: null }),
    } as unknown as SupabaseClient;
    return { db, rpc, items };
  }

  it("보드 변경에 한 번만 재시도한 뒤 비교를 요구한다", async () => {
    const { db, rpc } = setup();
    await expect(transaction("member", async tx => {
      await tx.load(["board"]);
      tx.writeBoard(board, "card", "doc");
    }, db)).rejects.toMatchObject({ code: "DOCUMENT_CHANGED", status: 409 });
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("조회 도중 원본 개정이 바뀌면 이전 응답을 폐기한다", async () => {
    const { db, items, rpc } = setup();
    items.mockResolvedValueOnce({ data: [{ id: "board", version: 1 }], error: null });
    const result = await transaction("member", async tx => {
      await tx.load(["board"]);
      return tx.raw("board").version;
    }, db);
    expect(result.value).toBe(2);
    expect(rpc).not.toHaveBeenCalled();
  });
});
