import "server-only";
import { after, NextResponse } from "next/server";
import type { SupabaseUserContext } from "../supabase/server";
import { processRequests } from "./executor";
import { recoverDocuments } from "./attach";
import { ensure, WorkError, type Data } from "./protocol";
import { WorkProviderError } from "./provider";
import { purgeExpired } from "./runs";
import { transaction, type WorkStore } from "./store";

function reply(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function read(request: Request, limit = 65_536): Promise<Data> {
  const query = new URL(request.url).searchParams;
  if (request.method === "DELETE") {
    const first = await request.body?.getReader().read();
    ensure(!query.size && (!first || first.done), 400, "INVALID_QUERY", "삭제 요청은 조건 헤더만 지정해 주세요.");
    const version = request.headers.get("if-match")?.match(/^(?:"([1-9]\d*)"|([1-9]\d*))$/);
    ensure(version, 400, "IF_MATCH_REQUIRED", "현재 개정을 If-Match로 지정해 주세요.");
    return { expectedRevision: Number(version[1] ?? version[2]), requestId: request.headers.get("idempotency-key") };
  }
  if (request.method === "GET") {
    ensure([...query.keys()].every(key => query.getAll(key).length === 1), 400, "INVALID_QUERY", "조회 조건이 중복되었습니다.");
    return Object.fromEntries(query);
  }
  ensure(!query.size && request.headers.get("content-type")?.split(";")[0] === "application/json",
    400, "INVALID_BODY", "JSON으로 요청해 주세요.");
  ensure(Number(request.headers.get("content-length") ?? "0") <= limit, 413, "INPUT_TOO_LARGE", "요청 크기를 줄여 주세요.");
  const packed = await request.text();
  ensure(Buffer.byteLength(packed) <= limit, 413, "INPUT_TOO_LARGE", "요청 크기를 줄여 주세요.");
  let body;
  try { body = JSON.parse(packed); }
  catch { throw new WorkError(400, "INVALID_BODY", "요청 형식을 확인해 주세요."); }
  ensure(body && typeof body === "object" && !Array.isArray(body));
  return body;
}

function pending(data: unknown): boolean {
  if (!data || typeof data !== "object") { return false; }
  if ("items" in data && Array.isArray(data.items)) { return data.items.some(pending); }
  if ("executionTarget" in data && data.executionTarget !== "server") { return false; }
  return "status" in data && ["queued", "claimed", "running"].includes(String(data.status));
}

function waitingDocuments(data: unknown): string[] {
  if (!data || typeof data !== "object") { return []; }
  if ("items" in data && Array.isArray(data.items)) { return data.items.flatMap(waitingDocuments); }
  const { runId, output } = data as { runId?: string; output?: { kind: string; state: string } };
  return runId && output?.kind === "document" && output.state === "pending" ? [runId] : [];
}

export async function workRoute<T>(request: Request, session: Promise<SupabaseUserContext>,
  handler: (tx: WorkStore, body: Data, queued: number) => Promise<T>,
  options: { status?: number; process?: boolean; clean?: boolean; maxBytes?: number } = {}) {
  return withWorkSession(request, session, async (owner, body) => {
    const { value, board } = await transaction(owner, (tx, limits) => handler(tx, body, limits.queued_count));
    if (options.process) {
      if (pending(value)) { after(() => processRequests(owner)); }
      const waiting = waitingDocuments(value);
      if (waiting.length) { after(() => recoverDocuments(owner, waiting)); }
    }
    if (options.clean) {
      after(async () => {
        try { await transaction(owner, purgeExpired); }
        catch (error) { console.warn("[work] retention", error instanceof WorkError ? error.code : "UNAVAILABLE"); }
      });
    }
    return board ? { ...value, board } : value;
  }, options.status, options.maxBytes);
}

export async function withWorkSession(request: Request, session: Promise<SupabaseUserContext>,
  handler: (owner: string, data: Data) => Promise<unknown>, status = 200, maxBytes?: number) {
  try {
    const auth = await session;
    ensure(auth.ok && request.headers.get("x-ct-owner") === auth.user.id, 401, "SESSION_CHANGED", "계정을 다시 확인해 주세요.");
    ensure(request.headers.get("sec-fetch-site") !== "cross-site", 403, "INVALID_ORIGIN", "같은 앱에서 요청해 주세요.");
    return reply(await handler(auth.user.id, await read(request, maxBytes)), status);
  } catch (error) {
    if (error instanceof WorkError) {
      return reply({ error: error.message, code: error.code, retryable: error.retryable }, error.status);
    }
    if (error instanceof WorkProviderError) {
      const status = error.code === "INPUT_TOO_LARGE" ? 413 : error.code === "INVALID_INPUT" ? 422 : 503;
      return reply({ error: error.message, code: error.code, retryable: status === 503,
        removable: status === 413 ? ["selectedRefs", "memoryRefs"] : undefined }, status);
    }
    console.warn("[work] request failed", error instanceof Error ? error.name : "UNAVAILABLE");
    return reply({ error: "업무 정보를 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.", code: "UNAVAILABLE", retryable: true }, 503);
  }
}
