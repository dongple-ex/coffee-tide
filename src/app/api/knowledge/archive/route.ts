import { createHash } from "node:crypto";
import { decryptIntegrationCredentials, encryptIntegrationCredentials } from "@/lib/auth/integrationCrypto";
import { NextRequest, NextResponse } from "next/server";
import { requireSupabaseUser } from "@/lib/supabase/server";
import {
  chunkArchiveContent,
  stableContentHash,
  type KnowledgeArchiveDocument,
} from "@/lib/knowledge/archive";
import { persistDriveSession, runGoogleDriveCall } from "@/lib/knowledge/archiveDrive";
import { extractArchiveKeywords } from "@/lib/knowledge/vocabulary";

const MAX_ARCHIVE_CHARS = 2_000_000;
const CANVAS_DOC_TYPES = new Set(["doc", "report", "email", "meeting_note", "checklist", "code"]);

type ArchiveReceipt = { digest: string } & (
  | { saved: "cloud" }
  | { saved: "drive"; fileId: string; url: string }
);

export async function POST(request: NextRequest) {
  const auth = await requireSupabaseUser();
  if (!auth.ok) return auth.response;

  try {
    const body = (await request.json()) as {
      document?: KnowledgeArchiveDocument;
      saveToDrive?: boolean;
      ownerId?: string;
      retryReceipt?: string;
    };
    if (body.ownerId !== undefined && body.ownerId !== auth.user.id) {
      return NextResponse.json({ code: "OWNER_CHANGED", error: "계정이 변경되었습니다. 문서를 다시 열어 주세요." }, { status: 409 });
    }
    const document = body.document;
    if (
      !document ||
      document.sourceKind !== "canvas" ||
      document.id !== `archive:canvas:${document.sourceId}` ||
      document.id.length > 300 ||
      typeof document.title !== "string" ||
      document.title.length > 500 ||
      !CANVAS_DOC_TYPES.has(document.docType) ||
      typeof document.content !== "string" ||
      !document.content.trim()
    ) {
      return NextResponse.json({ error: "유효한 완료 문서가 필요합니다." }, { status: 400 });
    }
    if (document.content.length > MAX_ARCHIVE_CHARS) {
      return NextResponse.json({ error: "문서는 200만 자까지 보관할 수 있습니다." }, { status: 413 });
    }

    const normalizedDocument: KnowledgeArchiveDocument = {
      ...document,
      title: document.title.trim() || "제목 없는 문서",
      contentHash: stableContentHash(`${document.title}\n${document.content}`),
      contentProvider: "supabase",
      driveFileId: undefined,
      driveUrl: undefined,
      privacyScope: "cloud_private",
      aiPolicy: "cloud_allowed",
      keywords: extractArchiveKeywords(document.title, document.content),
    };
    const saveToDrive = body.saveToDrive === true;
    if ((saveToDrive || body.retryReceipt !== undefined) &&
        (process.env.INTEGRATION_ENCRYPTION_SECRET || process.env.SESSION_ENCRYPTION_SECRET || "").length < 24) {
      return NextResponse.json({ error: "외부 보관 확인을 위한 서버 설정이 필요합니다." }, { status: 503 });
    }
    const digest = createHash("sha256").update(JSON.stringify([
      "canvas-archive", auth.user.id, document.id, document.docType, document.title, document.content,
      document.version, document.updatedAt,
    ])).digest("hex");
    const prior = typeof body.retryReceipt === "string" && body.retryReceipt.length <= 8192
      ? decryptIntegrationCredentials<ArchiveReceipt>(body.retryReceipt) : null;
    if (body.retryReceipt !== undefined && prior?.digest !== digest) {
      return NextResponse.json({ code: "INVALID_ARCHIVE_RETRY", error: "보관 기록이 일치하지 않습니다. 문서를 확인해 주세요." }, { status: 409 });
    }
    let driveStatus: "saved" | "not_requested" | "not_connected" | "auth_expired" | "failed" = "not_requested";
    if (saveToDrive && prior?.saved === "drive") {
      driveStatus = "saved";
      normalizedDocument.contentProvider = "google_drive";
      normalizedDocument.driveFileId = prior.fileId;
      normalizedDocument.driveUrl = prior.url;
    } else if (saveToDrive) {
      try {
        const driveResult = await runGoogleDriveCall((drive) =>
          drive.saveArchiveMarkdown({
            archiveId: normalizedDocument.id,
            title: normalizedDocument.title,
            body: normalizedDocument.content,
            contentHash: normalizedDocument.contentHash,
            archivedAt: normalizedDocument.archivedAt,
          })
        );
        if (driveResult.status === "ok") {
          driveStatus = "saved";
          normalizedDocument.contentProvider = "google_drive";
          normalizedDocument.driveFileId = driveResult.value.id;
          normalizedDocument.driveUrl = driveResult.value.webViewLink;
        } else {
          driveStatus = driveResult.status;
        }
        await persistDriveSession(driveResult);
      } catch {
        if (driveStatus !== "saved") { driveStatus = "failed"; }
        console.warn("[archive] Drive 연결 또는 세션 갱신을 확인하지 못했습니다.");
      }
    }

    let archive: unknown;
    let cloudStored = prior?.saved === "cloud";
    if (!cloudStored) {
      const databaseDocument = normalizedDocument.contentProvider === "google_drive"
        ? { ...normalizedDocument, content: "" }
        : normalizedDocument;
      try {
        const result = await auth.supabase.rpc("upsert_knowledge_archive", {
          p_archive: databaseDocument,
          p_chunks: chunkArchiveContent(normalizedDocument.id, normalizedDocument.content),
        });
        cloudStored = !result.error;
        archive = result.data;
      } catch {
        cloudStored = false;
      }
    }
    if (!cloudStored && driveStatus !== "saved") {
      return NextResponse.json({ error: "검색 인덱스를 저장하지 못했습니다." }, { status: 503 });
    }
    const retryReceipt = !cloudStored
      ? encryptIntegrationCredentials({ digest, saved: "drive", fileId: normalizedDocument.driveFileId, url: normalizedDocument.driveUrl })
      : saveToDrive && driveStatus !== "saved"
        ? encryptIntegrationCredentials({ digest, saved: "cloud" }) : undefined;
    return NextResponse.json({
      stored: true,
      cloudStored,
      archive,
      document: normalizedDocument,
      drive: { status: driveStatus, url: normalizedDocument.driveUrl },
      retryReceipt,
      warning: !cloudStored ? "검색 인덱스 동기화는 실패했지만 Drive 원문은 저장했습니다." : undefined,
    });
  } catch {
    return NextResponse.json({ error: "아카이브 저장에 실패했습니다." }, { status: 500 });
  }
}
