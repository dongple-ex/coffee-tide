import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const tableRows: Record<string, unknown[]> = {};

function tableQuery(table: string) {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "is", "order", "limit"]) {
    builder[method] = () => builder;
  }
  builder.maybeSingle = async () => ({ data: null, error: null });
  builder.then = (
    resolve: (value: { data: unknown[]; error: null }) => unknown,
    reject: (reason: unknown) => unknown
  ) => Promise.resolve({ data: tableRows[table] ?? [], error: null }).then(resolve, reject);
  return builder;
}

vi.mock("@/lib/auth/identity", () => ({
  resolveIdentity: async () => ({ id: "user-1", supabase: { from: (table: string) => tableQuery(table) } }),
}));

const searchCloudArchive = vi.fn();
vi.mock("@/lib/knowledge/archiveServer", () => ({
  searchCloudArchive: (...args: unknown[]) => searchCloudArchive(...args),
}));

import { POST } from "./route";

describe("POST /api/copilot archive evidence", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: "근거 기반 응답" }] } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("GEMINI_API_KEY", "test-api-key");
    vi.stubEnv("COPILOT_AI_PROVIDER", "gemini");
    for (const table of Object.keys(tableRows)) delete tableRows[table];
    searchCloudArchive.mockReset();
    searchCloudArchive.mockResolvedValue([
      {
        document: {
          id: "archive:canvas:doc-1",
          sourceKind: "canvas",
          sourceId: "doc-1",
          title: "고객 회의록",
          docType: "meeting_note",
          content: "",
          contentHash: "hash",
          createdAt: "2026-11-01T00:00:00.000Z",
          updatedAt: "2026-11-01T00:00:00.000Z",
          archivedAt: "2026-11-02T00:00:00.000Z",
          version: 1,
          chunkCount: 1,
          privacyScope: "cloud_private",
          aiPolicy: "cloud_allowed",
          keywords: ["고객", "회의"],
        },
        excerpt: "ARCHIVE_EXCERPT 후속 업무 3건",
        score: 1.2,
        storage: "cloud",
      },
    ]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("passes archive search hits to the Gemini prompt and the evidence list", async () => {
    const request = new Request("http://localhost/api/copilot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "고객 회의 후속 업무 알려줘", items: [] }),
    }) as unknown as NextRequest;

    const response = await POST(request);
    const payload = (await response.json()) as { evidences?: Array<{ itemId: string }> };

    expect(searchCloudArchive).toHaveBeenCalledTimes(1);
    expect(payload.evidences?.map((evidence) => evidence.itemId)).toContain("archive:canvas:doc-1");
    const sentToGemini = fetchMock.mock.calls.map((call) => String(call[1]?.body ?? "")).join("\n");
    expect(sentToGemini).toContain("ARCHIVE_EXCERPT");
  });

  it("passes completed work items matched by knowledge search to the Gemini prompt", async () => {
    searchCloudArchive.mockResolvedValue([]);
    tableRows.unified_items = [
      {
        id: "task-done-1",
        user_id: "user-1",
        source: "manual",
        title: "COMPLETED_TASK 고객 회의 후속 업무 정리",
        content: "고객 회의에서 나온 후속 업무를 정리했다",
        status: "completed",
        item_type: "task",
        category: "action_required",
        ai_policy: "cloud_allowed",
        privacy_scope: "cloud_private",
        version: 1,
        created_at: "2026-11-03T00:00:00.000Z",
        updated_at: "2026-11-03T00:00:00.000Z",
      },
    ];
    const request = new Request("http://localhost/api/copilot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "고객 회의 후속 업무 알려줘", items: [] }),
    }) as unknown as NextRequest;

    const response = await POST(request);
    const payload = (await response.json()) as { evidences?: Array<{ itemId: string }> };

    expect(payload.evidences?.map((evidence) => evidence.itemId)).toContain("task-done-1");
    const sentToGemini = fetchMock.mock.calls.map((call) => String(call[1]?.body ?? "")).join("\n");
    expect(sentToGemini).toContain("COMPLETED_TASK");
    expect(sentToGemini).toContain('\\"status\\":\\"completed\\"');
  });
});
