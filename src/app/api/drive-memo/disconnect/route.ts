import { NextRequest, NextResponse } from "next/server";
import { requireSignedInUser } from "@/lib/auth/apiGuard";
import { MemoError } from "@/lib/driveMemo/common";
import { disconnectMemo, memoContext } from "@/lib/driveMemo/context";
import { checkOrigin } from "@/lib/driveMemo/oauth";

const headers = { "Cache-Control": "private, no-store", "Vary": "Cookie" };

export async function POST(req: NextRequest) {
  try {
    checkOrigin(req);
    if (req.headers.get("x-coffeetide-memo") !== "1" ||
        req.headers.get("content-type")?.split(";")[0] !== "application/json" ||
        Number(req.headers.get("content-length")) > 1024) {
      throw new MemoError("invalid");
    }
    const ctx = await memoContext(await requireSignedInUser());
    const input = await req.json().catch(() => null);
    if (typeof input?.owner !== "string" || !input.owner || typeof input?.connection !== "string" || !input.connection) {
      throw new MemoError("invalid");
    }
    await disconnectMemo(ctx, input.owner, input.connection);
    return NextResponse.json({ connected: false, owner: ctx.owner }, { headers });
  } catch (error) {
    const reason = error instanceof MemoError ? error : new MemoError("unavailable");
    return NextResponse.json({ error: reason.code }, { status: reason.status, headers });
  }
}
