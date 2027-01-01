// Gmail 어댑터 — 백로그 A1 반영: source는 'gmail' (outlook과 별도 배지).

import type { MailHeader, MailHeaderScan } from "../signupSites/types";
import { UnifiedData } from "../types/unified";
import { AuthExpiredError } from "./outlook";

interface GmailHeader {
  name: string;
  value: string;
}

const HEADER_LIST_PAGE_SIZE = 500;
const HEADER_SCAN_CONCURRENCY = 8;
const HEADER_SCAN_RETRIES = 2;
const HEADER_SCAN_MAX_FAILURES = 5;
const HEADER_REQUEST_TIMEOUT_MS = 10_000;

function splitSender(from: string): { name: string; email: string } {
  const match = from.match(/^(.*)<([^<>]+)>\s*$/);
  return match
    ? { name: match[1].replace(/"/g, "").trim(), email: match[2].trim() }
    : { name: "", email: from.trim() };
}

export class GmailAdapter {
  constructor(private accessToken: string) {}

  private async api(path: string): Promise<Response> {
    const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me${path}`, {
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });
    if (res.status === 401) throw new AuthExpiredError("google");
    return res;
  }

  async fetchRecent(limit = 10, sinceDays?: number): Promise<UnifiedData[]> {
    const q = sinceDays ? `&q=${encodeURIComponent(`newer_than:${sinceDays}d`)}` : "";
    const listRes = await this.api(`/messages?maxResults=${limit}&labelIds=INBOX${q}`);
    if (!listRes.ok) throw new Error(`Gmail list ${listRes.status}: ${await listRes.text()}`);
    const list = (await listRes.json()) as { messages?: { id: string }[] };
    const ids = (list.messages || []).map((m) => m.id);

    const items: (UnifiedData | null)[] = await Promise.all(
      ids.map(async (id): Promise<UnifiedData | null> => {
        const res = await this.api(
          `/messages/${id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`
        );
        if (!res.ok) return null;
        const msg = (await res.json()) as {
          id: string;
          snippet?: string;
          internalDate?: string;
          payload?: { headers?: GmailHeader[] };
        };
        const header = (name: string) =>
          msg.payload?.headers?.find(
            (h) => h.name.toLowerCase() === name.toLowerCase()
          )?.value || "";
        const from = header("From");
        const emailMatch = from.match(/<([^>]+)>/);
        return {
          id: msg.id,
          source: "gmail",
          title: header("Subject") || "(제목 없음)",
          content: msg.snippet || "",
          created_at: msg.internalDate
            ? new Date(Number(msg.internalDate)).toISOString()
            : new Date().toISOString(),
          author: {
            name: from.replace(/<[^>]+>/, "").replace(/"/g, "").trim() || "알 수 없음",
            email: emailMatch?.[1],
          },
          url: `https://mail.google.com/mail/u/0/#inbox/${msg.id}`,
          status: "pending",
        };
      })
    );
    return items.filter((x): x is UnifiedData => x !== null);
  }

  private async headerApi(path: string): Promise<Response> {
    for (let attempt = 0; ; attempt += 1) {
      const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me${path}`, {
        headers: { Authorization: `Bearer ${this.accessToken}` },
        cache: "no-store",
        signal: AbortSignal.timeout(HEADER_REQUEST_TIMEOUT_MS),
      });
      if (res.ok || res.status === 404) {
        return res;
      }
      if (res.status === 401) {
        throw new AuthExpiredError("google");
      }
      const body = await res.text();
      if (res.status === 403 && /insufficient/i.test(body)) {
        throw new AuthExpiredError("google");
      }
      const limited = res.status === 429 || (res.status === 403 && /rateLimitExceeded/i.test(body));
      if (!limited || attempt >= HEADER_SCAN_RETRIES) {
        throw new Error(`Gmail headers ${res.status}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000 * 2 ** attempt));
    }
  }

  async scanHeaders(queries: readonly string[], limitPerQuery: number, budgetMs: number): Promise<MailHeaderScan> {
    const deadline = Date.now() + budgetMs;
    let truncated = false;
    const found = await Promise.all(
      queries.map(async (query) => {
        const ids: string[] = [];
        let pageToken: string | undefined;
        do {
          const params = new URLSearchParams({
            q: query,
            maxResults: String(Math.min(HEADER_LIST_PAGE_SIZE, limitPerQuery - ids.length)),
            ...(pageToken ? { pageToken } : {}),
          });
          const list = (await (await this.headerApi(`/messages?${params}`)).json()) as {
            messages?: { id: string }[];
            nextPageToken?: string;
          };
          ids.push(...(list.messages ?? []).map((message) => message.id));
          pageToken = list.nextPageToken;
        } while (pageToken && ids.length < limitPerQuery && Date.now() < deadline);
        truncated ||= Boolean(pageToken);
        return ids;
      })
    );

    const interleaved = Array.from({ length: Math.max(0, ...found.map((ids) => ids.length)) }, (_, index) =>
      found.flatMap((ids) => ids.slice(index, index + 1))
    ).flat();
    const pending = [...new Set(interleaved)];
    const headers: MailHeader[] = [];
    let failures = 0;
    let failure: unknown;
    const worker = async () => {
      while (pending.length > 0 && failures < HEADER_SCAN_MAX_FAILURES) {
        if (Date.now() >= deadline) {
          truncated = true;
          return;
        }
        const id = pending.shift()!;
        try {
          const res = await this.headerApi(
            `/messages/${id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From`
          );
          if (!res.ok) {
            continue;
          }
          const message = (await res.json()) as { internalDate?: string; payload?: { headers?: GmailHeader[] } };
          const header = (name: string) =>
            message.payload?.headers?.find((item) => item.name.toLowerCase() === name)?.value ?? "";
          const sender = splitSender(header("from"));
          headers.push({
            subject: header("subject"),
            fromName: sender.name,
            fromEmail: sender.email,
            receivedAt: message.internalDate ? new Date(Number(message.internalDate)).toISOString() : "",
            url: `https://mail.google.com/mail/u/0/#all/${id}`,
          });
        } catch (error) {
          if (error instanceof AuthExpiredError) {
            throw error;
          }
          failure = error;
          failures += 1;
        }
      }
    };
    await Promise.all(Array.from({ length: HEADER_SCAN_CONCURRENCY }, worker));
    if (failures > 0) {
      if (headers.length === 0) {
        throw failure;
      }
      console.warn("[coffeeTide] Gmail 헤더 일부만 확인했습니다", failure);
      truncated = true;
    }
    return { headers, truncated };
  }
}
