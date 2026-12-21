import { NextRequest, NextResponse } from "next/server";
import { requireSignedInUser } from "@/lib/auth/apiGuard";
import { MemoError, signature } from "@/lib/driveMemo/common";
import { getGrant, memoContext } from "@/lib/driveMemo/context";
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
    if (!input || (input.kind !== "memo" && input.kind !== "profile") ||
        Object.keys(input).length !== 3 || input.owner !== ctx.owner) {
      throw new MemoError("account");
    }
    const grant = await getGrant(ctx);
    if (!grant || input.connection !== grant.connection) {
      throw new MemoError("expired");
    }
    return NextResponse.json({ secret: signature("device-draft/v1", ctx.owner, input.kind) }, { headers });
  } catch (error) {
    const reason = error instanceof MemoError ? error : new MemoError("unavailable");
    return NextResponse.json({ error: reason.code }, { status: reason.status, headers });
  }
}
