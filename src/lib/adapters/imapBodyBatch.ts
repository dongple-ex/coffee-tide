import { isUtf8 } from "node:buffer";
import type { FetchMessageObject, MessageStructureObject } from "imapflow";
import type { ImapClient } from "./imapMail";
import { cleanHtmlContent, excerpt } from "./textUtils";

export const MAX_BODY_BYTES = 32 * 1024;
export const MAX_CONTENT_CHARS = 4_000;

/** 본문으로 쓸 파트를 고른다 — 첨부가 아닌 text/plain을 먼저, 없으면 text/html */
function textNode(structure?: MessageStructureObject): MessageStructureObject | null {
  if (!structure) {
    return null;
  }
  let plain: MessageStructureObject | null = null;
  let html: MessageStructureObject | null = null;
  const visit = (node: MessageStructureObject) => {
    if (node.disposition?.toLowerCase() === "attachment" || node.type.toLowerCase() === "message/rfc822") {
      return;
    }
    if (node.childNodes?.length) {
      node.childNodes.forEach(visit);
      return;
    }
    const type = node.type.toLowerCase();
    if (type === "text/plain" && !plain) {
      plain = node;
    }
    if (type === "text/html" && !html) {
      html = node;
    }
  };
  visit(structure);
  return plain ?? html;
}

export function pickTextPart(structure: MessageStructureObject | undefined) {
  const node = textNode(structure);
  return node && { part: node.part || "1", html: node.type.toLowerCase() === "text/html" };
}

export function hasEmptyTextPart(structure: MessageStructureObject | undefined) {
  return textNode(structure)?.size === 0;
}

function canBatch(node: MessageStructureObject) {
  const charset = node.parameters?.charset?.trim() || "us-ascii";
  return /^(?:utf-?8|(?:us-?)?ascii)$/i.test(charset) &&
    node.parameters?.format?.toLowerCase() !== "flowed" &&
    /^(?:7bit|8bit|base64|quoted-printable)$/i.test(node.encoding ?? "") &&
    (node.size === undefined || node.size <= MAX_BODY_BYTES);
}

function decodeBody(message: FetchMessageObject, key: string, node: MessageStructureObject): string | null {
  const data = message.bodyParts?.get(key);
  const origin = (message as { partialOrigins?: Map<string, number> }).partialOrigins?.get(key);
  if (!data || data.length > MAX_BODY_BYTES || (origin !== undefined && origin !== 0)) {
    return null;
  }
  if (!data.length) {
    return node.size === 0 ? "" : null;
  }
  let decoded = data;
  if (!message.binaryParts?.has(key)) {
    if ((node.size && data.length < node.size) || (data.length === MAX_BODY_BYTES && node.size !== data.length)) {
      return null;
    }
    const encoding = node.encoding?.toLowerCase();
    if (encoding === "base64") {
      const base64 = data.toString("latin1").replace(/\s/g, "");
      if (base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
        return null;
      }
      decoded = Buffer.from(base64, "base64");
    } else if (encoding === "quoted-printable") {
      const source = data.toString("latin1").replace(/(^|[^ \t])[ \t]+(?=\r?\n|$)/g, "$1").replace(/=\r?\n/g, "");
      if (/=(?![0-9a-f]{2})/i.test(source)) {
        return null;
      }
      decoded = Buffer.from(source.replace(/=([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))), "latin1");
    }
  }
  if (!isUtf8(decoded)) {
    return null;
  }
  const type = node.type.toLowerCase() === "text/html" ? "html" : "text";
  return excerpt(cleanHtmlContent(decoded.toString("utf8"), type), MAX_CONTENT_CHARS);
}

export async function fetchBodyBatch(
  client: ImapClient,
  messages: readonly { uid: number; bodyStructure?: MessageStructureObject }[]
): Promise<Map<number, string>> {
  const groups = new Map<string, Map<number, MessageStructureObject>>();
  for (const { uid, bodyStructure } of messages) {
    const node = textNode(bodyStructure);
    if (!node || !canBatch(node)) {
      continue;
    }
    const key = node === bodyStructure ? "text" : node.part;
    if (!key) {
      continue;
    }
    const group = groups.get(key) ?? new Map<number, MessageStructureObject>();
    group.set(uid, node);
    groups.set(key, group);
  }

  const bodies = new Map<number, string>();
  for (const [key, group] of groups) {
    if (group.size < 2) {
      continue;
    }
    let rows: FetchMessageObject[];
    try {
      rows = await client.fetchAll(
        [...group.keys()],
        { uid: true, bodyParts: [{ key, start: 0, maxLength: MAX_BODY_BYTES }] },
        { uid: true }
      );
    } catch (error) {
      if (!client.usable) {
        throw error;
      }
      console.warn("[coffeeTide] IMAP 본문 일괄 조회 실패, 개별 조회로 다시 시도합니다.");
      continue;
    }
    for (const row of rows) {
      const node = group.get(row.uid);
      if (node) {
        const body = decodeBody(row, key, node);
        if (body !== null) {
          bodies.set(row.uid, body);
        }
      }
    }
  }
  return bodies;
}
