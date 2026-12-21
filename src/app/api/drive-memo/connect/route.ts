import type { NextRequest } from "next/server";
import { requireSignedInUser } from "@/lib/auth/apiGuard";
import { memoContext } from "@/lib/driveMemo/context";
import { authFailure, checkOrigin, startMemoAuth } from "@/lib/driveMemo/oauth";

export async function POST(req: NextRequest) {
  try {
    checkOrigin(req);
    const ctx = await memoContext(await requireSignedInUser());
    return await startMemoAuth(req, ctx);
  } catch (error) {
    return authFailure(req, error);
  }
}
