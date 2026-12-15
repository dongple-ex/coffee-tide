import "server-only";
import { isDeepStrictEqual } from "node:util";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminSupabaseClient } from "../supabase/server";
import type { WorkspaceItem } from "../data/contracts";
import { mapUnifiedItemFromDb } from "../data/mappers";
import type { Stored, Tables } from "./records";
import { ensure, found, WorkError, type Data } from "./protocol";

type Table = keyof Tables;
interface Change { table: Table; op: "put" | "delete"; row: object }
interface BoardWrite { id: string; version: number; attributes: object; cardId: string; documentId: string; attachRunId?: string }
interface Limits { revision: number; queued_count: number; active_run_id: string | null }

export function available<T>(result: { data: T; error: unknown }): NonNullable<T> {
  if (result.error || result.data == null) {
    throw new WorkError(503, "UNAVAILABLE", "저장소에서 현재 상태를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }
  return result.data;
}

export function adminClient() {
  const db = createAdminSupabaseClient();
  ensure(db, 503, "NOT_CONFIGURED", "업무 저장소의 서버 설정을 확인해 주세요.");
  return db;
}

export class WorkStore {
  private readonly items = new Map<string, Data>();
  private readonly changes: Change[] = [];
  private board?: BoardWrite;
  private localCard?: { agentId: string; agentRevision: number; bindingRevision: number; policyVersion: number };
  private rebased = false;
  private deadline?: number;
  private initial?: Limits;
  constructor(readonly owner: string, readonly db: SupabaseClient) {}

  private async limits(): Promise<Limits> {
    const rows = available(await this.db.from("work_agent_limits").select("revision,queued_count,active_run_id")
      .eq("user_id", this.owner).limit(1));
    return rows[0] ?? { revision: 0, queued_count: 0, active_run_id: null };
  }

  async begin() {
    this.initial = await this.limits();
    return this.initial;
  }

  async one<T extends Table>(table: T, filter: Partial<Tables[T]>): Promise<Stored<Tables[T]> | undefined> {
    const rows = available(await this.db.from(table).select("*").eq("user_id", this.owner).match(filter).limit(2));
    ensure(rows.length <= 1, 503, "AMBIGUOUS", "저장된 항목이 하나인지 확인할 수 없습니다.");
    return rows[0] as Stored<Tables[T]> | undefined;
  }

  async rows<T extends Table>(table: T, filter: Partial<Tables[T]>, max = 100): Promise<Stored<Tables[T]>[]> {
    const rows = available(await this.db.from(table).select("*").eq("user_id", this.owner).match(filter).limit(max + 1));
    ensure(rows.length <= max, 503, "INCOMPLETE", "조회한 항목 전체를 확인하지 못했습니다.");
    return rows as Stored<Tables[T]>[];
  }

  async serverQueue() {
    const rows = available(await this.db.from("work_agent_runs").select("*").eq("user_id", this.owner)
      .eq("status", "queued").or("scope->executionTarget.is.null,scope->>executionTarget.eq.server").limit(6));
    ensure(rows.length <= 5, 503, "INCOMPLETE", "대기 중인 서버 요청 수를 확인할 수 없습니다.");
    return rows as Stored<Tables["work_agent_runs"]>[];
  }

  async load(ids: string[]) {
    const missing = [...new Set(ids)].filter(key => !this.items.has(key));
    for (let i = 0; i < missing.length; i += 10) {
      const rows = available(await this.db.from("unified_items").select("*").eq("user_id", this.owner)
        .in("id", missing.slice(i, i + 10)));
      for (const row of rows) { this.items.set(row.id, row); }
    }
  }

  async item(key: string) {
    await this.load([key]);
    const row = found(this.items.get(key));
    ensure(row.user_id === this.owner && row.id === key && typeof row.item_type === "string" &&
      typeof row.version === "number" && row.version > 0 && Number.isSafeInteger(row.version), 404, "NOT_FOUND", "항목 정보를 확인할 수 없습니다.");
    return mapUnifiedItemFromDb(row);
  }

  raw(key: string) { return found(this.items.get(key)); }

  discardInput() {
    ensure(!this.board && this.changes.length === 0);
    this.items.clear();
    this.deadline = undefined;
  }

  get validUntil() { return this.deadline; }

  before(time: string | number) {
    const at = typeof time === "string" ? Date.parse(time) : time;
    ensure(Number.isFinite(at) && at > Date.now(), 410, "EXPIRED", "사용 기한이 지났습니다. 현재 자료를 다시 확인해 주세요.");
    this.deadline = Math.min(this.deadline ?? at, at);
  }

  put<T extends Table>(table: T, value: Tables[T]) {
    const row = { ...value } as Data;
    for (const key of ["user_id", "updated_at", "created_at"]) { delete row[key]; }
    if (table === "work_input_grants" || table === "work_request_receipts") { delete row.task_id; }
    if (table === "work_agent_runs") {
      for (const key of ["parent_run_id", "parent_output_revision", "memory_refs", "execution_target"]) { delete row[key]; }
    }
    this.changes.push({ table, op: "put", row });
  }

  delete<T extends Table>(table: T, key: Partial<Tables[T]>) {
    this.changes.push({ table, op: "delete", row: key });
  }

  writeBoard(item: WorkspaceItem, cardId: string, documentId: string, expected = item.version, attachRunId?: string) {
    ensure(!this.board && this.items.has(item.id) && item.attributes);
    this.rebased = expected !== item.version;
    this.board = { id: item.id, version: item.version, attributes: item.attributes, cardId, documentId, attachRunId };
  }

  writeLocalCard(item: WorkspaceItem, cardId: string, documentId: string, assignment: NonNullable<WorkStore["localCard"]>) {
    this.writeBoard(item, cardId, documentId);
    this.localCard = assignment;
  }

  async finish() {
    const revision = found(this.initial).revision;
    if (!this.changes.length && !this.board) {
      const current = new WorkStore(this.owner, this.db);
      await current.load([...this.items.keys()]);
      if (!isDeepStrictEqual(current.items, this.items) || (await this.limits()).revision !== revision) { return { retry: true }; }
      if (this.deadline) { this.before(this.deadline); }
      return { retry: false };
    }
    const result = available(await this.db.rpc(this.localCard ? "work_commit_local_card" : "work_commit", {
      p_user: this.owner, p_revision: revision, p_items: [...this.items.values()],
      p_changes: this.changes, p_board: this.localCard ? { ...this.board, ...this.localCard } : this.board ?? null, p_deadline: this.deadline ? new Date(this.deadline).toISOString() : null,
    })) as { ok: boolean; revision?: number; code?: string; board?: Data };
    if (result.ok) {
      ensure(result.revision === revision + 1 && (!this.board || result.board?.id === this.board.id),
        503, "UNVERIFIED_WRITE", "저장 응답을 확인하지 못했습니다. 같은 요청으로 다시 확인해 주세요.");
      return { retry: false, board: result.board ? mapUnifiedItemFromDb(result.board) : undefined };
    }
    ensure(!this.rebased || result.code !== "DOCUMENT_CHANGED", 409, "DOCUMENT_CHANGED", "보드가 다시 바뀌었습니다. 최신 문서를 확인해 주세요.");
    if (result.code === "REVISION_CHANGED" || result.code === "SOURCE_CHANGED" || result.code === "DOCUMENT_CHANGED") {
      return { retry: true, code: result.code };
    }
    if (result.code === "EXPIRED") { throw new WorkError(410, "EXPIRED", "저장 전에 사용 기한이 지났습니다."); }
    throw new WorkError(503, "WRITE_FAILED", "저장을 완료하지 못했습니다. 같은 요청 번호로 다시 확인해 주세요.");
  }
}

export async function transaction<T>(owner: string, run: (tx: WorkStore, limits: Limits) => Promise<T>, db = adminClient()) {
  let documentRetries = 0;
  for (let attempt = 0; attempt < 8; attempt++) {
    const tx = new WorkStore(owner, db);
    const limits = await tx.begin();
    const value = await run(tx, limits);
    const result = await tx.finish();
    if (!result.retry) { return { value, board: result.board }; }
    if (result.code === "DOCUMENT_CHANGED") { documentRetries++; }
    if (attempt === 7 || documentRetries > 1) {
      throw new WorkError(409, result.code ?? "REVISION_CHANGED", "처리 중 상태가 달라졌습니다. 최신 내용을 확인해 주세요.", true);
    }
  }
  throw new WorkError(503, "UNAVAILABLE", "업무 저장소에 다시 연결해 주세요.");
}
