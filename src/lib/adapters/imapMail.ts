// IMAP 메일 어댑터 — 네이버·카카오 메일의 받은편지함을 읽기 전용으로 조회한다.
// 접속 정보는 mail/imapMailProviders.ts 기준표에서만 가져오며 사용자가 서버 주소를 정할 수 없다.

import { createHash, randomUUID } from "node:crypto";
import { ImapFlow } from "imapflow";
import type { MessageStructureObject } from "imapflow";
import { IMAP_MAIL_PROVIDERS, ImapMailProviderId, normalizeMailAddress } from "../mail/imapMailProviders";
import type { SessionData } from "../auth/session";
import type { MailHeader, MailHeaderScan } from "../signupSites/types";
import { UnifiedData } from "../types/unified";
import { fetchBodyBatch, hasEmptyTextPart, MAX_BODY_BYTES, MAX_CONTENT_CHARS, pickTextPart } from "./imapBodyBatch";
import { cacheImapMail, readCachedImapMail, shareImapFetch } from "./imapMailCache";
import { cleanHtmlContent, excerpt } from "./textUtils";

const CONNECT_TIMEOUT_MS = 8_000;
const SOCKET_TIMEOUT_MS = 15_000;
/** 접속부터 수집 종료까지 허용하는 전체 시간 — 넘으면 연결을 끊어 /api/mails 응답을 붙잡지 않는다 */
const SESSION_DEADLINE_MS = 20_000;
const HEADER_BATCH_SIZE = 500;
const HEADER_SCAN_GRACE_MS = 10_000;
const HEADER_EXCLUDED_USES = new Set(["\\Sent", "\\Drafts", "\\Junk", "\\Trash", "\\All"]);
const HEADER_EXCLUDED_NAMES = /^(보낸\s*(메일함|편지함)|임시\s*보관함|스팸\s*(메일함|편지함)?|휴지통|지운\s*(메일함|편지함)|내게\s*쓴\s*(메일함|편지함))$/;

export { pickTextPart };

/** 아이디·앱 비밀번호가 거절됐거나 메일 서비스에서 IMAP 사용이 꺼져 있을 때 */
export class ImapAuthError extends Error {
  constructor(public provider: ImapMailProviderId) {
    super(`${provider} IMAP authentication failed`);
  }
}

/** 어댑터가 쓰는 imapflow 기능만 추린 형태 — 시험에서 가짜 클라이언트를 넣는다 */
export type ImapClient = Pick<
  ImapFlow,
  "connect" | "logout" | "close" | "mailboxOpen" | "search" | "fetchAll" | "download" | "usable" | "on" | "off" | "list"
>;

export interface ImapConnectOptions {
  provider: ImapMailProviderId;
  user: string;
  password: string;
  verifyOnly?: boolean;
}

export type ImapClientFactory = (options: ImapConnectOptions) => ImapClient;

const createImapFlowClient: ImapClientFactory = ({ provider, user, password, verifyOnly }) => {
  const preset = IMAP_MAIL_PROVIDERS[provider];
  return new ImapFlow({
    host: preset.host,
    port: preset.port,
    secure: true,
    auth: { user, pass: password },
    logger: false,
    disableAutoIdle: true,
    verifyOnly,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  });
};

function isAuthenticationFailure(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { authenticationFailed?: unknown }).authenticationFailed === true
  );
}

function toIso(value: Date | string | undefined): string | null {
  if (!value) return null;
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

export class ImapMailAdapter {
  private cacheScope?: string;

  constructor(
    private provider: ImapMailProviderId,
    private credentials: { user: string; password: string },
    private createClient: ImapClientFactory = createImapFlowClient
  ) {}

  useSessionCache({ userEmail, createdAt }: Pick<SessionData, "userEmail" | "createdAt">) {
    this.cacheScope = userEmail && createdAt
      ? createHash("sha256").update(JSON.stringify([userEmail, createdAt])).digest("base64url")
      : undefined;
  }

  private async withClient<T>(
    verifyOnly: boolean,
    run: (client: ImapClient) => Promise<T>,
    deadlineMs = SESSION_DEADLINE_MS
  ): Promise<T> {
    const client = this.createClient({
      provider: this.provider,
      user: this.credentials.user,
      password: this.credentials.password,
      verifyOnly,
    });
    let fail!: (error: Error) => void;
    const interrupted = new Promise<never>((_, reject) => {
      fail = reject;
    });
    client.on("error", fail);
    const deadline = setTimeout(() => fail(new Error("IMAP 응답 시간이 초과되었습니다")), deadlineMs);
    const execute = async () => {
      await client.connect();
      const result = await run(client);
      if (client.usable) {
        await client.logout();
      }
      return result;
    };
    try {
      return await Promise.race([interrupted, execute()]);
    } catch (error) {
      if (isAuthenticationFailure(error)) {
        throw new ImapAuthError(this.provider);
      }
      throw error;
    } finally {
      clearTimeout(deadline);
      client.close();
      client.off("error", fail);
    }
  }

  /** 로그인만 확인하고 끊는다. 실패하면 ImapAuthError 또는 접속 오류를 던진다 */
  async verify(): Promise<void> {
    await this.withClient(true, async () => undefined);
  }

  /** since 이후에 받은 메일을 최신순으로 limit건까지 가져온다 */
  async fetchRecent(limit: number, since: Date): Promise<UnifiedData[]> {
    const address = normalizeMailAddress(this.provider, this.credentials.user);
    if (!address.ok) {
      throw new Error(address.error);
    }
    const accountId = createHash("sha256").update(address.email).digest("hex").slice(0, 32);
    const scope = this.cacheScope ??= randomUUID();
    return this.withClient(false, async (client) => {
      const mailbox = await client.mailboxOpen("INBOX", { readOnly: true });
      const uids = await client.search({ since }, { uid: true });
      if (!uids) {
        throw new Error("IMAP 받은편지함 검색에 실패했습니다");
      }
      if (uids.length === 0) {
        return [];
      }

      const targets = [...uids].sort((a, b) => b - a).slice(0, limit);
      const idPrefix = `${this.provider}-${accountId}-${mailbox.uidValidity}-`;
      const cacheable = mailbox.uidValidity > 0n;
      const load = () => this.loadMessages(client, targets, scope, idPrefix, cacheable);
      if (!cacheable) {
        return load();
      }
      return shareImapFetch(scope + idPrefix + targets.join(","), load, SESSION_DEADLINE_MS);
    });
  }

  async scanHeaders(limitPerFolder: number, budgetMs: number): Promise<MailHeaderScan> {
    return this.withClient(false, async (client) => {
      const deadline = Date.now() + budgetMs;
      const { webUrl } = IMAP_MAIL_PROVIDERS[this.provider];
      const listed = (await client.list()).filter(
        (folder) =>
          folder.path.toUpperCase() !== "INBOX" &&
          !folder.flags.has("\\Noselect") &&
          !folder.flags.has("\\NonExistent") &&
          !HEADER_EXCLUDED_USES.has(folder.specialUse ?? "") &&
          !HEADER_EXCLUDED_NAMES.test(folder.name)
      );
      const headers: MailHeader[] = [];
      let truncated = false;
      for (const path of ["INBOX", ...listed.map((folder) => folder.path)]) {
        try {
          const mailbox = await client.mailboxOpen(path, { readOnly: true });
          const oldest = Math.max(1, mailbox.exists - limitPerFolder + 1);
          truncated ||= oldest > 1;
          for (let end = mailbox.exists; end >= oldest; end -= HEADER_BATCH_SIZE) {
            if (Date.now() >= deadline) {
              return { headers, truncated: true };
            }
            const start = Math.max(oldest, end - HEADER_BATCH_SIZE + 1);
            const messages = await client.fetchAll(`${start}:${end}`, { uid: true, envelope: true, internalDate: true });
            for (const message of messages) {
              const sender = message.envelope?.from?.[0];
              headers.push({
                subject: message.envelope?.subject?.trim() ?? "",
                fromName: sender?.name?.trim() ?? "",
                fromEmail: sender?.address ?? "",
                receivedAt: toIso(message.internalDate) ?? toIso(message.envelope?.date) ?? "",
                url: webUrl,
              });
            }
          }
        } catch (error) {
          if (path === "INBOX" && headers.length === 0) {
            throw error;
          }
          console.warn(
            `[coffeeTide] ${this.provider} 메일함 일부를 확인하지 못했습니다`,
            error instanceof Error ? error.message : error
          );
          truncated = true;
          if (!client.usable) {
            return { headers, truncated };
          }
        }
      }
      return { headers, truncated };
    }, budgetMs + HEADER_SCAN_GRACE_MS);
  }

  private async loadMessages(
    client: ImapClient,
    targets: number[],
    scope: string,
    idPrefix: string,
    cacheable: boolean
  ): Promise<UnifiedData[]> {
    const items = new Map<number, UnifiedData>();
    const missing = new Set<number>();
    for (const uid of targets) {
      const cached = cacheable ? readCachedImapMail(scope + idPrefix + uid) : undefined;
      if (cached) {
        items.set(uid, cached);
      } else {
        missing.add(uid);
      }
    }
    const messages = missing.size ? await client.fetchAll(
      [...missing],
      { uid: true, envelope: true, bodyStructure: true, internalDate: true },
      { uid: true }
    ) : [];
    const rows = new Map<number, (typeof messages)[number]>();
    for (const message of messages) {
      if (!missing.has(message.uid) || !(message.envelope || message.bodyStructure || message.internalDate)) {
        continue;
      }
      const previous = rows.get(message.uid);
      rows.set(message.uid, previous ? {
        ...previous,
        envelope: message.envelope ?? previous.envelope,
        bodyStructure: message.bodyStructure ?? previous.bodyStructure,
        internalDate: message.internalDate ?? previous.internalDate,
      } : message);
    }
    const requested = [...rows.values()];
    const batched = await fetchBodyBatch(client, requested);
    const preset = IMAP_MAIL_PROVIDERS[this.provider];
    for (const message of requested) {
      const sender = message.envelope?.from?.[0];
      const content = batched.get(message.uid) ?? await this.readBody(client, message.uid, message.bodyStructure);
      const item: UnifiedData = {
        id: idPrefix + message.uid,
        source: this.provider,
        title: message.envelope?.subject?.trim() || "(제목 없음)",
        content: content ?? "",
        created_at:
          toIso(message.internalDate) ??
          toIso(message.envelope?.date) ??
          new Date().toISOString(),
        author: {
          name: sender?.name?.trim() || sender?.address || "알 수 없음",
          email: sender?.address || undefined,
        },
        url: preset.webUrl,
        status: "pending",
      };
      items.set(message.uid, item);
      if (cacheable && content !== null && message.envelope) {
        cacheImapMail(scope + item.id, item);
      }
    }
    return targets.flatMap(uid => items.get(uid) ?? []);
  }

  private async readBody(
    client: ImapClient,
    uid: number,
    structure: MessageStructureObject | undefined
  ): Promise<string | null> {
    const target = pickTextPart(structure);
    if (!target) {
      return structure ? "" : null;
    }
    try {
      const download = await client.download(String(uid), target.part, {
        uid: true,
        maxBytes: MAX_BODY_BYTES,
      });
      if (!download.content) {
        return null;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of download.content) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) {
        return hasEmptyTextPart(structure) ? "" : null;
      }
      return excerpt(cleanHtmlContent(text, target.html ? "html" : "text"), MAX_CONTENT_CHARS);
    } catch (error) {
      // 연결이 끊긴 경우에는 남은 메일도 읽을 수 없으므로 수집 전체를 실패로 돌린다
      if (!client.usable) throw error;
      console.warn(
        `[coffeeTide] ${this.provider} 메일 본문을 읽지 못해 제목만 가져옵니다 (uid ${uid})`,
        error instanceof Error ? error.message : error
      );
      return null;
    }
  }
}
