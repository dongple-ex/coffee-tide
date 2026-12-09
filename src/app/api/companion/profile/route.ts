// 👤 GET/POST /api/companion/profile — 캐릭터별 관계 단계·호감도 프로필 조회 및 1회 로컬 이관 API

import { NextRequest, NextResponse } from "next/server";
import { createCompanionDomainEvent } from "@/lib/companion/eventLedger";
import { normalizeLegacyImportExp } from "@/lib/companion/relationshipEngine";
import {
  applyCompanionEventWithRetry,
  isSameOriginRequest,
  isValidPersonaId,
  requireAffectionContext,
} from "@/lib/companion/serverContext";

export async function GET(req: NextRequest) {
  try {
    const scope = req.nextUrl.searchParams.get("scope");
    const context = await requireAffectionContext();
    if (!context.ok) return context.response;

    if (scope === "all") {
      const profiles = await context.repo.listProfiles();
      return NextResponse.json({
        success: true,
        active: true,
        profiles,
      });
    }

    const personaId = req.nextUrl.searchParams.get("personaId") || "karina";
    if (!isValidPersonaId(personaId)) {
      return NextResponse.json({ success: false, error: "invalid_persona_id" }, { status: 400 });
    }

    const profile = await context.repo.getProfile(personaId);
    return NextResponse.json({
      success: true,
      active: true,
      profile,
    });
  } catch (error) {
    console.error("[GET /api/companion/profile] Failed", error);
    return NextResponse.json(
      {
        success: false,
        error: "companion_profile_load_failed",
      },
      { status: 500 }
    );
  }
}

/** 기존 기기 로컬 호감도를 서버 companion_profiles로 평생 1회 안전 이관 */
export async function POST(req: NextRequest) {
  try {
    if (!isSameOriginRequest(req)) {
      return NextResponse.json({ success: false, error: "invalid_request_origin" }, { status: 403 });
    }
    const body = (await req.json()) as {
      personaId?: unknown;
      legacyExp?: unknown;
      legacyCompletedTasksCount?: unknown;
    };

    const personaId = typeof body.personaId === "string" ? body.personaId : "karina";
    if (!isValidPersonaId(personaId)) {
      return NextResponse.json({ success: false, error: "invalid_persona_id" }, { status: 400 });
    }
    const rawLegacyExp = typeof body.legacyExp === "number" ? body.legacyExp : 0;
    const normalizedExp = normalizeLegacyImportExp(rawLegacyExp);
    const legacyCompletedTasksCount =
      typeof body.legacyCompletedTasksCount === "number" &&
      Number.isFinite(body.legacyCompletedTasksCount)
        ? Math.min(10000, Math.max(0, Math.round(body.legacyCompletedTasksCount)))
        : 0;

    const context = await requireAffectionContext();
    if (!context.ok) return context.response;

    const current = await context.repo.getProfile(personaId);
    if (normalizedExp <= 0 || current.bondExp > 0 || current.version > 1) {
      return NextResponse.json({
        success: true,
        imported: false,
        profile: current,
      });
    }

    const applied = await applyCompanionEventWithRetry({
      repo: context.repo,
      personaId,
      buildEvent: (existingEvents) =>
        createCompanionDomainEvent({
          userId: context.userId,
          personaId,
          eventType: "legacy_relationship_imported",
          authority: "legacy_import",
          payload: {
            legacyExp: normalizedExp,
            legacyCompletedTasksCount,
          },
          timezone: "Asia/Seoul",
          existingDayEvents: existingEvents,
        }),
    });

    return NextResponse.json({
      success: true,
      imported: applied.recorded,
      profile: applied.profile,
    });
  } catch (error) {
    console.error("[POST /api/companion/profile] Failed", error);
    return NextResponse.json(
      {
        success: false,
        error: "companion_profile_import_failed",
      },
      { status: 500 }
    );
  }
}
