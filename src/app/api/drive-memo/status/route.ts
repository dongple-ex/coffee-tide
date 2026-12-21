import { NextRequest, NextResponse } from "next/server";
import { MemoError } from "@/lib/driveMemo/common";
import { requireSignedInUser } from "@/lib/auth/apiGuard";
import { getGrant, isMemoPaused, memoContext, pilotEnabled, registrationId } from "@/lib/driveMemo/context";

const headers = { "Cache-Control": "private, no-store", "Vary": "Cookie" };

export async function GET(req: NextRequest) {
  try {
    if (req.nextUrl.searchParams.get("registration") === "1") {
      return NextResponse.json({ registration: await registrationId(await requireSignedInUser()) }, { headers });
    }
    if (!pilotEnabled()) {
      throw new MemoError("disabled");
    }
    const ctx = await memoContext(await requireSignedInUser());
    const grant = await getGrant(ctx);
    return NextResponse.json({
      enabled: true, owner: ctx.owner, connected: Boolean(grant),
      ...(grant ? { connection: grant.connection } : { paused: await isMemoPaused(ctx) }),
    }, { headers });
  } catch (error) {
    const known = error instanceof MemoError;
    const status = known && error.code === "disabled" ? 200 : known ? error.status : 503;
    return NextResponse.json({ enabled: false, error: known ? error.code : "unavailable" }, { headers, status });
  }
}
