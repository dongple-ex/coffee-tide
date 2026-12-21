import { NextRequest, NextResponse } from "next/server";
import { requireSignedInUser } from "@/lib/auth/apiGuard";
import { MemoError } from "@/lib/driveMemo/common";
import { isMemoPaused, memoContext } from "@/lib/driveMemo/context";
import { checkOrigin } from "@/lib/driveMemo/oauth";
import { readMemo, saveMemo } from "@/lib/driveMemo/memo";

const headers = { "Cache-Control": "private, no-store", "Vary": "Cookie" };

function failure(error: unknown) {
  const reason = error instanceof MemoError ? error : new MemoError("unavailable");
  return NextResponse.json({ error: reason.code, detail: reason.detail }, { status: reason.status, headers });
}

export async function GET() {
  try {
    const ctx = await memoContext(await requireSignedInUser());
    const result = await readMemo(ctx, "profile");
    return NextResponse.json(result.connected ? result : {
      ...result, owner: ctx.owner, paused: await isMemoPaused(ctx),
    }, { headers });
  } catch (error) {
    return failure(error);
  }
}

export async function PUT(req: NextRequest) {
  try {
    checkOrigin(req);
    if (req.headers.get("x-coffeetide-memo") !== "1" ||
        req.headers.get("content-type")?.split(";")[0] !== "application/json" ||
        Number(req.headers.get("content-length")) > 100000) {
      throw new MemoError("invalid");
    }
    const ctx = await memoContext(await requireSignedInUser());
    const input: unknown = await req.json().catch(() => null);
    return NextResponse.json(await saveMemo(ctx, input, "profile"), { headers });
  } catch (error) {
    return failure(error);
  }
}
