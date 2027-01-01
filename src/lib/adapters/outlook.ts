// Outlook 어댑터 — Microsoft Graph 받은편지함 조회 + 답장 초안 write-back (doc/spec/phase5-write-back.md §2.2).
// 백로그 A3 반영: 401 시 AuthExpiredError를 던져 라우트에서 반응형 리프레시 1회 재시도.

import type { MailHeader, MailHeaderScan } from "../signupSites/types";
import { UnifiedData } from "../types/unified";
import { cleanHtmlContent } from "./textUtils";

export class AuthExpiredError extends Error {
  constructor(public channel: string) {
    super(`${channel} token expired or revoked`);
  }
}

interface GraphMessage {
  id?: string;
  subject?: string;
  body?: { content?: string; contentType?: "html" | "text" };
  receivedDateTime?: string;
  from?: { emailAddress?: { name?: string; address?: string } };
  webLink?: string;
  importance?: string;
}

const GRAPH_ROOT = "https://graph.microsoft.com/v1.0";
const HEADER_PAGE_SIZE = 500;
const HEADER_REQUEST_TIMEOUT_MS = 10_000;
const HEADER_EXCLUDED_FOLDERS = ["junkemail", "deleteditems", "sentitems", "drafts"] as const;

export class OutlookAdapter {
  constructor(private accessToken: string) {}

  private async graph(path: string, init?: RequestInit): Promise<Response> {
    const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        "Content-Type": "application/json",
        ...(init?.headers || {}),
      },
    });
    if (res.status === 401) throw new AuthExpiredError("outlook");
    return res;
  }

  async fetchRecent(limit = 10, sinceIso?: string): Promise<UnifiedData[]> {
    const filter = sinceIso
      ? `&$filter=${encodeURIComponent(`receivedDateTime ge ${sinceIso}`)}`
      : "";
    const res = await this.graph(
      `/me/mailFolders/inbox/messages?$top=${limit}&$orderby=receivedDateTime desc${filter}&$select=id,subject,body,receivedDateTime,from,webLink,importance`
    );
    if (!res.ok) throw new Error(`Graph messages ${res.status}`);
    const json = (await res.json()) as { value?: GraphMessage[] };
    return (json.value || []).map((m) => this.map(m));
  }

  private async headerJson<T>(path: string): Promise<T | null> {
    const res = await this.graph(path, { cache: "no-store", signal: AbortSignal.timeout(HEADER_REQUEST_TIMEOUT_MS) });
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) throw new Error(`Graph headers ${res.status}`);
    return (await res.json()) as T;
  }

  async scanHeaders(limit: number, budgetMs: number): Promise<MailHeaderScan> {
    const deadline = Date.now() + budgetMs;
    const folders = await Promise.all(
      HEADER_EXCLUDED_FOLDERS.map((name) => this.headerJson<{ id?: string }>(`/me/mailFolders/${name}?$select=id`))
    );
    const excluded = new Set(folders.map((folder) => folder?.id).filter(Boolean));
    const headers: MailHeader[] = [];
    let scanned = 0;
    let path: string | undefined =
      `/me/messages?$top=${HEADER_PAGE_SIZE}&$orderby=receivedDateTime desc&$select=subject,from,receivedDateTime,parentFolderId,webLink`;
    while (path) {
      if (scanned >= limit || Date.now() >= deadline) {
        return { headers, truncated: true };
      }
      type Page = { value?: (GraphMessage & { parentFolderId?: string })[]; "@odata.nextLink"?: string };
      let page: Page | null;
      try {
        page = await this.headerJson<Page>(path);
      } catch (error) {
        if (error instanceof AuthExpiredError || scanned === 0) {
          throw error;
        }
        console.warn("[coffeeTide] Outlook 헤더 일부만 확인했습니다", error);
        return { headers, truncated: true };
      }
      const messages = page?.value ?? [];
      scanned += messages.length;
      for (const message of messages) {
        if (message.parentFolderId && excluded.has(message.parentFolderId)) {
          continue;
        }
        headers.push({
          subject: message.subject ?? "",
          fromName: message.from?.emailAddress?.name ?? "",
          fromEmail: message.from?.emailAddress?.address ?? "",
          receivedAt: message.receivedDateTime ?? "",
          url: message.webLink ?? "",
        });
      }
      const next: string | undefined = page?.["@odata.nextLink"];
      if (next && !next.startsWith(`${GRAPH_ROOT}/`)) {
        throw new Error("Graph nextLink host mismatch");
      }
      path = next?.slice(GRAPH_ROOT.length);
    }
    return { headers, truncated: false };
  }

  private map(message: GraphMessage): UnifiedData {
    return {
      id: message.id || "",
      source: "outlook",
      title: message.subject || "(제목 없음)",
      content: cleanHtmlContent(message.body?.content || "", message.body?.contentType),
      created_at: message.receivedDateTime || new Date().toISOString(),
      author: {
        name: message.from?.emailAddress?.name || "알 수 없음",
        email: message.from?.emailAddress?.address || undefined,
      },
      url: message.webLink || "",
      status: "pending",
    };
  }

  /** 답장 초안 생성 → 본문 채워 임시보관함 저장. draft id 반환. */
  async saveReplyDraft(messageId: string, draftText: string): Promise<string> {
    const createRes = await this.graph(`/me/messages/${messageId}/createReply`, {
      method: "POST",
    });
    if (!createRes.ok) throw new Error(`createReply ${createRes.status}`);
    const draft = (await createRes.json()) as { id?: string };
    if (!draft.id) throw new Error("createReply returned no id");

    const patchRes = await this.graph(`/me/messages/${draft.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        body: { contentType: "text", content: draftText },
      }),
    });
    if (!patchRes.ok) throw new Error(`draft PATCH ${patchRes.status}`);
    return draft.id;
  }
}
