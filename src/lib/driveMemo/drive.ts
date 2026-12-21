import "server-only";

import { randomUUID } from "node:crypto";
import { digest, MemoError, signature } from "./common";

const API = "https://www.googleapis.com";
const FOLDER = "application/vnd.google-apps.folder";
const formats = {
  memo: { folder: "CoffeeTide · 개인 메모", mime: "text/plain", extension: "txt" },
  profile: { folder: "CoffeeTide · 개인 프로필", mime: "application/json", extension: "json" },
  memory: { folder: "CoffeeTide · AI 기억", mime: "application/json", extension: "json" },
} as const;
export type DriveDocument = keyof typeof formats;
const MAX_BYTES = 64_000;
const FIELDS = "id,mimeType,parents,driveId,ownedByMe,owners(permissionId),shared,trashed,shortcutDetails(targetId),appProperties,version,size,sha256Checksum";

type Item = {
  id: string;
  mimeType: string;
  parents: string[];
  driveId?: string;
  ownedByMe: boolean;
  owners: { permissionId: string }[];
  shared: boolean;
  trashed: boolean;
  shortcutDetails?: unknown;
  appProperties: Record<string, string>;
  version: string;
  size: string;
  sha256Checksum?: string;
};

type Permission = {
  type: string;
  role: string;
  id: string;
  permissionDetails?: { inherited: boolean; role?: string }[];
};

export function documentOwner(owner: string, kind: DriveDocument) {
  return kind === "memo" ? owner : signature(kind, owner);
}

function checkId(id: string) {
  if (typeof id !== "string" || !/^[\w-]+$/.test(id) || id === "root" || id === "generateIds") {
    throw new MemoError("invalid");
  }
}

async function driveError(response: Response): Promise<MemoError> {
  const { status } = response;
  if (status === 401) { return new MemoError("expired"); }
  if (status === 404) { return new MemoError("permission", 404); }
  if (status === 409 || status === 412) { return new MemoError("conflict", status); }
  if (status === 429) { return new MemoError("retry", 429); }
  if (status === 403) {
    const error = await response.json().catch(() => null);
    const reason = error?.error?.errors?.[0]?.reason;
    if (["storageQuotaExceeded", "activeItemCreationLimitExceeded", "numChildrenInNonRootLimitExceeded"].includes(reason)) {
      return new MemoError("quota");
    }
    if (["rateLimitExceeded", "userRateLimitExceeded", "dailyLimitExceeded"].includes(reason)) {
      return new MemoError("retry", 429);
    }
    return new MemoError("permission");
  }
  return new MemoError(status >= 500 || status === 408 ? "retry" : "unavailable");
}

class AdvancedVersion extends MemoError {
  constructor(readonly version: string) {
    super("conflict");
  }
}

export class MemoDrive {
  private identity?: { permissionId: string; root: string; implicitRoot: boolean };
  private readonly owner: string;
  private readonly format: (typeof formats)[DriveDocument];

  constructor(
    private readonly token: string,
    owner: string,
    private readonly checkAccess?: () => Promise<void>,
    private readonly kind: DriveDocument = "memo",
  ) {
    this.owner = documentOwner(owner, kind);
    this.format = formats[kind];
  }

  private async request(path: string, init?: RequestInit): Promise<Response> {
    if (this.kind === "memory" || init?.method || path.endsWith("?alt=media")) {
      await this.checkAccess?.();
    }
    const prefix = path.startsWith("upload/") || path.startsWith("drive/v2/") ? "/" : "/drive/v3/";
    const response = await fetch(`${API}${prefix}${path}`, {
      ...init,
      headers: { ...init?.headers, Authorization: `Bearer ${this.token}` },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    }).catch(() => { throw new MemoError("retry"); });
    if (!response.ok) {
      throw await driveError(response);
    }
    return response;
  }

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await this.request(path, init);
    const data = await response.json().catch(() => { throw new MemoError("retry"); });
    if (!data || typeof data !== "object") { throw new MemoError("unavailable"); }
    return data;
  }

  private async account() {
    if (!this.identity) {
      const [about, folder] = await Promise.all([
        this.json<{ user: { permissionId: string } }>("about?fields=user(permissionId)"),
        this.json<{ id: string }>("files/root?fields=id").catch((error: unknown) => {
          if (error instanceof MemoError && error.status === 404) {
            return null;
          }
          throw error;
        }),
      ]);
      const permissionId = about.user?.permissionId;
      if (!permissionId) { throw new MemoError("account"); }
      let root = folder?.id;
      if (!folder) {
        const account = await this.json<{ rootFolderId: string; permissionId: string }>(
          "drive/v2/about?fields=rootFolderId,permissionId",
        );
        if (account.permissionId !== permissionId) { throw new MemoError("account"); }
        root = account.rootFolderId;
      }
      if (!root) { throw new MemoError("account"); }
      checkId(root);
      this.identity = { permissionId, root, implicitRoot: !folder };
    }
    return this.identity;
  }

  async allocate(count: number): Promise<string[]> {
    if (!Number.isInteger(count) || count < 1 || count > 1000) { throw new MemoError("invalid"); }
    const { ids } = await this.json<{ ids: string[] }>(`files/generateIds?count=${count}&fields=ids`);
    if (!Array.isArray(ids) || ids.length !== count || new Set(ids).size !== count) {
      throw new MemoError("unavailable");
    }
    ids.forEach(checkId);
    return ids;
  }

  private async permissions(id: string, owner: string) {
    let found = false;
    let page = "";
    const seen = new Set<string>();
    do {
      if (seen.has(page)) { throw new MemoError("permission"); }
      seen.add(page);
      const path = `files/${id}/permissions?includePermissionsForView=published&fields=nextPageToken,permissions(id,type,role,permissionDetails(inherited,role))`;
      const data = await this.json<{ permissions: Permission[]; nextPageToken?: string }>(
        page ? `${path}&pageToken=${encodeURIComponent(page)}` : path,
      );
      if (!Array.isArray(data.permissions)) { throw new MemoError("permission"); }
      for (const entry of data.permissions) {
        if (found || entry?.type !== "user" || entry.role !== "owner" || entry.id !== owner) {
          throw new MemoError("permission", 403, "sharing");
        }
        const details = entry.permissionDetails;
        if (details?.some(detail => detail.inherited !== false) &&
            !(details.some(detail => detail.inherited === false && detail.role === "owner") &&
              details.every(detail => typeof detail.inherited === "boolean" &&
                ["owner", "writer", "commenter", "reader"].includes(detail.role ?? "")))) {
          throw new MemoError("permission", 403, "inherited");
        }
        found = true;
      }
      page = data.nextPageToken ?? "";
    } while (page);
    if (!found) { throw new MemoError("permission", 403, "missing"); }
  }

  private async create(id: string, body: string, boundary?: string) {
    const path = boundary ? "upload/drive/v3/files?uploadType=multipart&" : "files?";
    try {
      const item = await this.json<Item>(`${path}ignoreDefaultVisibility=true&fields=${FIELDS}`, {
        method: "POST",
        headers: { "Content-Type": boundary ? `multipart/related; boundary=${boundary}` : "application/json" },
        body,
      });
      return { item, duplicate: false };
    } catch (error) {
      if (!(error instanceof MemoError) || error.status !== 409) { throw error; }
      const item = await this.json<Item>(`files/${id}?fields=${FIELDS}`);
      return { item, duplicate: true };
    }
  }

  private async inspect(id: string, mime: string, parents: string[], created?: Item) {
    const { permissionId } = await this.account();
    const item = created ?? await this.json<Item>(`files/${id}?fields=${FIELDS}`);
    if (item.id !== id || item.mimeType !== mime || item.trashed !== false || item.shared !== false ||
        item.driveId || item.shortcutDetails || item.ownedByMe !== true || item.owners?.length !== 1 ||
        item.owners[0]?.permissionId !== permissionId || item.parents?.length !== 1 ||
        !parents.includes(item.parents[0]) || !item.appProperties) {
      throw new MemoError("permission");
    }
    await this.permissions(id, permissionId);
    return item;
  }

  private async folder(id: string, created?: Item) {
    const { root } = await this.account();
    const { appProperties } = await this.inspect(id, FOLDER, [root], created);
    if (appProperties.ctFolder !== signature("folder", this.owner, id)) {
      throw new MemoError("permission", 403, "signature");
    }
  }

  async pendingLocation(requireEmpty = false, legacyOnly = false) {
    const query = new URLSearchParams({
      q: `trashed = false and mimeType = '${FOLDER}' and name = '${this.format.folder}'`,
      fields: "nextPageToken,incompleteSearch,files(id)",
      spaces: "drive",
      pageSize: "2",
    });
    type List = { files: { id: string }[]; nextPageToken?: string; incompleteSearch?: boolean };
    const candidates = await this.json<List>(`files?${query}`);
    if (!Array.isArray(candidates.files) || candidates.incompleteSearch ||
        candidates.nextPageToken || candidates.files.length > 1) {
      throw new MemoError("conflict");
    }
    if (candidates.files.length === 0) {
      return null;
    }
    const id = candidates.files[0].id;
    checkId(id);
    await this.folder(id);
    query.set("q", `'${id}' in parents`);
    const contents = await this.json<List>(`files?${query}`);
    if (!Array.isArray(contents.files) || contents.incompleteSearch || contents.nextPageToken ||
        contents.files.length > 1 || ((requireEmpty || this.kind !== "memo") && contents.files.length)) {
      throw new MemoError("conflict");
    }
    if (!contents.files.length) {
      return { folder: id };
    }
    const file = contents.files[0].id;
    checkId(file);
    const item = await this.memo(id, file);
    if (legacyOnly && item.appProperties.ctRequiresHead) {
      throw new MemoError("conflict");
    }
    return { folder: id, id: file, version: item.version };
  }

  async pendingFolder(): Promise<string | null> {
    return (await this.pendingLocation(true))?.folder ?? null;
  }

  async ensureFolder(id: string): Promise<void> {
    checkId(id);
    const { root, implicitRoot } = await this.account();
    const { item } = await this.create(id, JSON.stringify({
      id, name: this.format.folder, mimeType: FOLDER, parents: implicitRoot ? undefined : [root],
      appProperties: { ctFolder: signature("folder", this.owner, id) },
    }));
    await this.folder(id, item);
  }

  private async memo(folder: string, id: string, created?: Item) {
    const { root } = await this.account();
    const item = await this.inspect(id, this.format.mime, created ? [root, folder] : [folder], created);
    const { ctDigest, ctMemo } = item.appProperties;
    if (!/^[a-f0-9]{64}$/.test(ctDigest) || ctMemo !== signature("memo", this.owner, folder, id, ctDigest)) {
      throw new MemoError("permission");
    }
    if (typeof item.version !== "string" || !/^\d+$/.test(item.version) ||
        typeof item.size !== "string" || !/^\d+$/.test(item.size) || Number(item.size) > MAX_BYTES ||
        (item.sha256Checksum && item.sha256Checksum !== ctDigest)) {
      throw new MemoError("conflict");
    }
    return item;
  }

  private async download(item: Item) {
    const response = await this.request(`files/${item.id}?alt=media`);
    const reader = response.body?.getReader();
    if (!reader) { throw new MemoError("retry"); }
    const bytes = new Uint8Array(Number(item.size));
    let offset = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) { break; }
        if (offset + value.length > bytes.length) {
          await reader.cancel();
          throw new MemoError("conflict");
        }
        bytes.set(value, offset);
        offset += value.length;
      }
    } catch (error) {
      if (error instanceof MemoError) { throw error; }
      throw new MemoError("retry");
    } finally {
      reader.releaseLock();
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true }).decode(bytes);
    } catch {
      throw new MemoError("conflict");
    }
    if (offset !== bytes.length || digest(text) !== item.appProperties.ctDigest) { throw new MemoError("conflict"); }
    return { text, version: item.version };
  }

  async read(folder: string, id: string, version?: string): Promise<{ text: string; version: string }> {
    checkId(folder);
    checkId(id);
    await this.folder(folder);
    const item = await this.memo(folder, id);
    if (version !== undefined && item.version !== version) {
      if (/^\d+$/.test(version) && BigInt(item.version) > BigInt(version)) {
        throw new AdvancedVersion(item.version);
      }
      throw new MemoError("conflict");
    }
    return this.download(item);
  }

  async readCommitted(folder: string, id: string, version: string) {
    try {
      return await this.read(folder, id, version);
    } catch (error) {
      if (!(error instanceof AdvancedVersion)) {
        throw error;
      }
      return this.read(folder, id, error.version);
    }
  }

  async write(folder: string, id: string, text: string): Promise<string> {
    checkId(folder);
    checkId(id);
    if (folder === id || Buffer.byteLength(text) > MAX_BYTES || !text.isWellFormed()) {
      throw new MemoError("invalid");
    }
    const { root, implicitRoot } = await this.account();
    const ctDigest = digest(text);
    const metadata = {
      id, name: `${this.kind}-${id}.${this.format.extension}`, mimeType: this.format.mime, parents: implicitRoot ? undefined : [root],
      appProperties: { ctDigest, ctMemo: signature("memo", this.owner, folder, id, ctDigest), ctRequiresHead: "1" },
    };
    const boundary = randomUUID();
    const body = [
      `--${boundary}`, "Content-Type: application/json; charset=UTF-8", "", JSON.stringify(metadata),
      `--${boundary}`, `Content-Type: ${this.format.mime}; charset=UTF-8`, "", text, `--${boundary}--`, "",
    ].join("\r\n");
    const created = await this.create(id, body, boundary);
    const item = await this.memo(folder, id, created.item);
    if (item.appProperties.ctDigest !== ctDigest) { throw new MemoError("conflict"); }
    if (item.parents[0] === root && (created.duplicate || !item.sha256Checksum)) {
      await this.download(item);
    }
    await this.folder(folder);
    if (item.parents[0] === folder) {
      return (await this.download(item)).version;
    }
    const moved = await this.json<{ version: string }>(
      `files/${id}?addParents=${folder}&removeParents=${root}&fields=version`,
      { method: "PATCH", headers: { "Content-Type": "application/json" }, body: "{}" },
    );
    if (typeof moved.version !== "string" || !/^\d+$/.test(moved.version)) { throw new MemoError("retry"); }
    const verified = await this.read(folder, id);
    if (verified.text !== text || BigInt(verified.version) < BigInt(moved.version)) {
      throw new MemoError("conflict");
    }
    if (verified.version !== moved.version) {
      const stable = await this.read(folder, id, verified.version);
      if (stable.text !== text) { throw new MemoError("conflict"); }
    }
    return verified.version;
  }
}
