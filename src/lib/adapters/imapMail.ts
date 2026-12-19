// IMAP 메일 어댑터 — 네이버·카카오 메일의 받은편지함을 읽기 전용으로 조회한다.
// 접속 정보는 mail/imapMailProviders.ts 기준표에서만 가져오며 사용자가 서버 주소를 정할 수 없다.

import { createHash } from "node:crypto";
import { ImapFlow } from "imapflow";
import type { MessageStructureObject } from "imapflow";
import { IMAP_MAIL_PROVIDERS, ImapMailProviderId, normalizeMailAddress } from "../mail/imapMailProviders";
import { UnifiedData } from "../types/unified";
import { cleanHtmlContent, excerpt } from "./textUtils";

const CONNECT_TIMEOUT_MS = 8_000;
const SOCKET_TIMEOUT_MS = 15_000;
/** 접속부터 수집 종료까지 허용하는 전체 시간 — 넘으면 연결을 끊어 /api/mails 응답을 붙잡지 않는다 */
const SESSION_DEADLINE_MS = 20_000;
const MAX_BODY_BYTES = 32 * 1024;
const MAX_CONTENT_CHARS = 4_000;

/** 아이디·앱 비밀번호가 거절됐거나 메일 서비스에서 IMAP 사용이 꺼져 있을 때 */
export class ImapAuthError extends Error {
  constructor(public provider: ImapMailProviderId) {
    super(`${provider} IMAP authentication failed`);
  }
}

/** 어댑터가 쓰는 imapflow 기능만 추린 형태 — 시험에서 가짜 클라이언트를 넣는다 */
export type ImapClient = Pick<
  ImapFlow,
  "connect" | "logout" | "close" | "mailboxOpen" | "search" | "fetchAll" | "download" | "usable" | "on" | "off"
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

interface TextPart {
  part: string;
  html: boolean;
}

/** 본문으로 쓸 파트를 고른다 — 첨부가 아닌 text/plain을 먼저, 없으면 text/html */
export function pickTextPart(structure: MessageStructureObject | undefined): TextPart | null {
  if (!structure) return null;
  let plain: TextPart | null = null;
  let html: TextPart | null = null;
  const visit = (node: MessageStructureObject) => {
    if (node.disposition?.toLowerCase() === "attachment" || node.type.toLowerCase() === "message/rfc822") {
      return;
    }
    if (node.childNodes?.length) {
      node.childNodes.forEach(visit);
      return;
    }
    const type = node.type.toLowerCase();
    // 단일 파트 메일은 루트 노드에 part 번호가 없고 본문은 "1"로 내려받는다
    const part = node.part || "1";
    if (type === "text/plain" && !plain) plain = { part, html: false };
    if (type === "text/html" && !html) html = { part, html: true };
  };
  visit(structure);
  return plain ?? html;
}

function toIso(value: Date | string | undefined): string | null {
  if (!value) return null;
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

export class ImapMailAdapter {
  constructor(
    private provider: ImapMailProviderId,
    private credentials: { user: string; password: string },
    private createClient: ImapClientFactory = createImapFlowClient
  ) {}

  private async withClient<T>(
    verifyOnly: boolean,
    run: (client: ImapClient) => Promise<T>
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
    const deadline = setTimeout(() => fail(new Error("IMAP 응답 시간이 초과되었습니다")), SESSION_DEADLINE_MS);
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
      const messages = await client.fetchAll(
        targets,
        { uid: true, envelope: true, bodyStructure: true, internalDate: true },
        { uid: true }
      );
      messages.sort((a, b) => b.uid - a.uid);

      const preset = IMAP_MAIL_PROVIDERS[this.provider];
      const items: UnifiedData[] = [];
      for (const message of messages) {
        const sender = message.envelope?.from?.[0];
        items.push({
          id: `${this.provider}-${accountId}-${mailbox.uidValidity}-${message.uid}`,
          source: this.provider,
          title: message.envelope?.subject?.trim() || "(제목 없음)",
          content: await this.readBody(client, message.uid, message.bodyStructure),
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
        });
      }
      return items;
    });
  }

  private async readBody(
    client: ImapClient,
    uid: number,
    structure: MessageStructureObject | undefined
  ): Promise<string> {
    const target = pickTextPart(structure);
    if (!target) return "";
    try {
      const download = await client.download(String(uid), target.part, {
        uid: true,
        maxBytes: MAX_BODY_BYTES,
      });
      if (!download.content) return "";
      const chunks: Buffer[] = [];
      for await (const chunk of download.content) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const text = Buffer.concat(chunks).toString("utf8");
      return excerpt(cleanHtmlContent(text, target.html ? "html" : "text"), MAX_CONTENT_CHARS);
    } catch (error) {
      // 연결이 끊긴 경우에는 남은 메일도 읽을 수 없으므로 수집 전체를 실패로 돌린다
      if (!client.usable) throw error;
      console.warn(
        `[coffeeTide] ${this.provider} 메일 본문을 읽지 못해 제목만 가져옵니다 (uid ${uid})`,
        error instanceof Error ? error.message : error
      );
      return "";
    }
  }
}
