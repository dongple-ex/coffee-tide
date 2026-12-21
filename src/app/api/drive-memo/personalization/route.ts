import { NextRequest, NextResponse } from "next/server";
import { requireSignedInUser } from "@/lib/auth/apiGuard";
import { MemoError } from "@/lib/driveMemo/common";
import { memoContext } from "@/lib/driveMemo/context";
import { preferences } from "@/lib/driveMemo/memoryPolicy";
import { checkOrigin } from "@/lib/driveMemo/oauth";
import {
  applyPersonalization, beginPersonalization, configurePersonalization, personalizationInfo,
} from "@/lib/driveMemo/personalization";

const headers = { "Cache-Control": "private, no-store", "Vary": "Cookie" };

export async function POST(req: NextRequest) {
  try {
    checkOrigin(req);
    if (req.headers.get("x-coffeetide-memo") !== "1" ||
        req.headers.get("content-type")?.split(";")[0] !== "application/json" ||
        Number(req.headers.get("content-length")) > 4096) {
      throw new MemoError("invalid");
    }
    const input = await req.json().catch(() => null);
    if (!input || typeof input.owner !== "string") { throw new MemoError("invalid"); }
    const exact = (...fields: string[]) => Object.keys(input).length === fields.length + 2 &&
      fields.every(field => Object.hasOwn(input, field));
    const ctx = await memoContext(await requireSignedInUser());
    if (input.owner !== ctx.owner) { throw new MemoError("account"); }

    if (input.action === "inspect" && exact()) {
      return NextResponse.json(await personalizationInfo(ctx), { headers });
    }
    if (input.action === "begin" && exact()) {
      return NextResponse.json(await beginPersonalization(ctx), { headers });
    }
    if (input.action === "apply" && exact("permit") && typeof input.permit === "string") {
      return NextResponse.json(await applyPersonalization(ctx, input.permit), { headers });
    }
    if (input.action === "configure" && exact("revision", "version", "connection", "epoch", "ids", "approved") &&
        input.approved === true && Array.isArray(input.ids) && input.ids.length <= Object.keys(preferences).length &&
        input.ids.every((id: unknown) => typeof id === "string" && id.length === 36) &&
        new Set(input.ids).size === input.ids.length) {
      return NextResponse.json(await configurePersonalization(ctx, input), { headers });
    }
    throw new MemoError("invalid");
  } catch (error) {
    const reason = error instanceof MemoError ? error : new MemoError("unavailable");
    return NextResponse.json({ error: reason.code }, { headers, status: reason.status });
  }
}
