// 🤝 POST /api/companion/interactions — 서버 검증 기반 안전 호감도·상호작용 API

import { NextRequest, NextResponse } from "next/server";
import { createCompanionDomainEvent } from "@/lib/companion/eventLedger";
import {
  applyCompanionEventWithRetry,
  isSameOriginRequest,
  isValidPersonaId,
  requireAffectionContext,
} from "@/lib/companion/serverContext";
import type { WorkspaceItem } from "@/lib/data/contracts";

type ReceiptResult = {
  status?: string;
  serverItem?: WorkspaceItem;
};

type SupportedInteractionType =
  | "task_progress"
  | "task_completed"
  | "daily_reflection_saved"
  | "artifact_accepted";

const SUPPORTED_TYPES = new Set<SupportedInteractionType>([
  "task_progress",
  "task_completed",
  "daily_reflection_saved",
  "artifact_accepted",
]);

export async function POST(req: NextRequest) {
  try {
    if (!isSameOriginRequest(req)) {
      return NextResponse.json({ success: false, error: "invalid_request_origin" }, { status: 403 });
    }
    const body: Record<string, unknown> = await req.json();
    const {
      personaId = "karina",
      interactionType,
      receiptId,
      sourceItemId,
      artifactId,
      payload: rawPayload,
    } = body;

    if (
      typeof interactionType !== "string" ||
      !SUPPORTED_TYPES.has(interactionType as SupportedInteractionType)
    ) {
      return NextResponse.json(
        { success: false, accepted: false, error: "unsupported_receipt_type" },
        { status: 422 }
      );
    }
    if (typeof personaId !== "string" || !isValidPersonaId(personaId)) {
      return NextResponse.json({ success: false, error: "invalid_persona_id" }, { status: 400 });
    }
    if (sourceItemId !== undefined && typeof sourceItemId !== "string") {
      return NextResponse.json({ success: false, error: "invalid_source_item_id" }, { status: 400 });
    }

    const context = await requireAffectionContext();
    if (!context.ok) return context.response;

    const repo = context.repo;

    if (interactionType === "task_progress") {
      if (typeof receiptId !== "string" || !receiptId || receiptId.length > 160) {
        return NextResponse.json({ success: false, error: "verified_receipt_required" }, { status: 400 });
      }
      const { data: receipt, error: receiptError } = await context.supabase
        .from("sync_mutation_receipts")
        .select("result")
        .eq("user_id", context.userId)
        .eq("mutation_id", receiptId)
        .maybeSingle();
      if (receiptError) {
        return NextResponse.json({ success: false, error: "receipt_verification_failed" }, { status: 500 });
      }

      const receiptResult = receipt?.result as ReceiptResult | undefined;
      const verifiedItem = receiptResult?.serverItem;
      if (!receiptResult || !["applied", "duplicate"].includes(receiptResult.status || "") || !verifiedItem) {
        return NextResponse.json({ success: false, accepted: false, error: "unverified_receipt" }, { status: 422 });
      }
      if (typeof sourceItemId === "string" && sourceItemId !== verifiedItem.id) {
        return NextResponse.json({ success: false, accepted: false, error: "receipt_item_mismatch" }, { status: 422 });
      }

      const attributes = verifiedItem.attributes || {};
      const applied = await applyCompanionEventWithRetry({
        repo,
        personaId,
        buildEvent: (existingEvents) =>
          createCompanionDomainEvent({
            userId: context.userId,
            personaId,
            eventType: "task_progressed",
            authority: "server_receipt",
            sourceItemId: verifiedItem.id,
            sourceVersion: verifiedItem.version,
            sourceReceiptId: receiptId,
            payload: {
              itemId: verifiedItem.id,
              sourceVersion: verifiedItem.version,
              isSample: attributes.isSample === true,
              isMock: attributes.isMock === true,
            },
            timezone: "Asia/Seoul",
            existingDayEvents: existingEvents,
          }),
      });

      return NextResponse.json({
        success: true,
        accepted: applied.recorded,
        eventRecorded: applied.recorded,
        duplicate: !applied.recorded,
        bondDelta: applied.bondDelta,
        profile: applied.profile,
        isLevelUp: applied.isLevelUp,
        transitionSceneKey: applied.transitionSceneKey,
      });
    }

    if (interactionType === "task_completed") {
      let verifiedItemId: string | null = null;
      let verifiedVersion = 1;
      let verifiedAttributes: Record<string, unknown> = {};
      let verifiedReceiptId: string | undefined;

      if (typeof receiptId === "string" && receiptId.length > 0 && receiptId.length <= 160) {
        const { data: receipt } = await context.supabase
          .from("sync_mutation_receipts")
          .select("result")
          .eq("user_id", context.userId)
          .eq("mutation_id", receiptId)
          .maybeSingle();
        const receiptResult = receipt?.result as ReceiptResult | undefined;
        const verifiedItem = receiptResult?.serverItem;
        if (
          receiptResult &&
          ["applied", "duplicate"].includes(receiptResult.status || "") &&
          verifiedItem &&
          verifiedItem.status === "completed"
        ) {
          verifiedItemId = verifiedItem.id;
          verifiedVersion = verifiedItem.version || 1;
          verifiedAttributes = verifiedItem.attributes || {};
          verifiedReceiptId = receiptId;
        }
      }

      if (!verifiedItemId && typeof sourceItemId === "string" && sourceItemId.length > 0) {
        const { data: itemRow, error: itemError } = await context.supabase
          .from("unified_items")
          .select("id, status, version, attributes")
          .eq("user_id", context.userId)
          .eq("id", sourceItemId)
          .is("deleted_at", null)
          .maybeSingle();
        if (itemError) {
          return NextResponse.json({ success: false, error: "item_verification_failed" }, { status: 500 });
        }
        if (itemRow && itemRow.status === "completed") {
          verifiedItemId = String(itemRow.id);
          verifiedVersion = Number(itemRow.version) || 1;
          verifiedAttributes =
            itemRow.attributes && typeof itemRow.attributes === "object"
              ? (itemRow.attributes as Record<string, unknown>)
              : {};
        }
      }

      if (!verifiedItemId) {
        return NextResponse.json(
          { success: false, accepted: false, error: "unverified_completed_task" },
          { status: 422 }
        );
      }

      const applied = await applyCompanionEventWithRetry({
        repo,
        personaId,
        buildEvent: (existingEvents) =>
          createCompanionDomainEvent({
            userId: context.userId,
            personaId,
            eventType: "task_completed",
            authority: verifiedReceiptId ? "server_receipt" : "server_domain",
            sourceItemId: verifiedItemId!,
            sourceVersion: verifiedVersion,
            sourceReceiptId: verifiedReceiptId,
            payload: {
              itemId: verifiedItemId!,
              sourceVersion: verifiedVersion,
              isPlanned: true,
              isImportant: true,
              isSample: verifiedAttributes.isSample === true,
              isMock: verifiedAttributes.isMock === true,
            },
            timezone: "Asia/Seoul",
            existingDayEvents: existingEvents,
          }),
      });

      return NextResponse.json({
        success: true,
        accepted: applied.recorded,
        eventRecorded: applied.recorded,
        duplicate: !applied.recorded,
        bondDelta: applied.bondDelta,
        profile: applied.profile,
        isLevelUp: applied.isLevelUp,
        transitionSceneKey: applied.transitionSceneKey,
      });
    }

    if (interactionType === "daily_reflection_saved") {
      const safePayload =
        rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
          ? (rawPayload as Record<string, unknown>)
          : {};
      const applied = await applyCompanionEventWithRetry({
        repo,
        personaId,
        buildEvent: (existingEvents) =>
          createCompanionDomainEvent({
            userId: context.userId,
            personaId,
            eventType: "daily_reflection_saved",
            authority: "server_domain",
            sourceItemId: typeof sourceItemId === "string" ? sourceItemId : undefined,
            payload: safePayload,
            timezone: "Asia/Seoul",
            existingDayEvents: existingEvents,
          }),
      });

      return NextResponse.json({
        success: true,
        accepted: applied.recorded,
        eventRecorded: applied.recorded,
        duplicate: !applied.recorded,
        bondDelta: applied.bondDelta,
        profile: applied.profile,
        isLevelUp: applied.isLevelUp,
        transitionSceneKey: applied.transitionSceneKey,
      });
    }

    // artifact_accepted
    if (typeof artifactId !== "string" || !artifactId.trim() || artifactId.length > 160) {
      return NextResponse.json({ success: false, error: "artifact_id_required" }, { status: 400 });
    }
    const applied = await applyCompanionEventWithRetry({
      repo,
      personaId,
      buildEvent: (existingEvents) =>
        createCompanionDomainEvent({
          userId: context.userId,
          personaId,
          eventType: "artifact_accepted",
          authority: "server_domain",
          sourceItemId: typeof sourceItemId === "string" ? sourceItemId : artifactId,
          payload: { artifactId },
          timezone: "Asia/Seoul",
          existingDayEvents: existingEvents,
        }),
    });

    return NextResponse.json({
      success: true,
      accepted: applied.recorded,
      eventRecorded: applied.recorded,
      duplicate: !applied.recorded,
      bondDelta: applied.bondDelta,
      profile: applied.profile,
      isLevelUp: applied.isLevelUp,
      transitionSceneKey: applied.transitionSceneKey,
    });
  } catch (error) {
    console.error("[POST /api/companion/interactions] Failed", error);
    return NextResponse.json(
      {
        success: false,
        error: "companion_interaction_failed",
      },
      { status: 500 }
    );
  }
}
