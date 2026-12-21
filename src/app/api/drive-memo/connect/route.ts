import type { NextRequest } from "next/server";
import { requireSignedInUser } from "@/lib/auth/apiGuard";
import { MemoError } from "@/lib/driveMemo/common";
import { memoContext } from "@/lib/driveMemo/context";
import { authFailure, checkOrigin, startMemoAuth } from "@/lib/driveMemo/oauth";

export async function POST(req: NextRequest) {
  try {
    checkOrigin(req);
    const ctx = await memoContext(await requireSignedInUser());
    if (req.body) {
      if (req.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded" ||
          Number(req.headers.get("content-length")) > 1024) {
        throw new MemoError("invalid");
      }
      const owners = (await req.formData()).getAll("owner");
      if (owners.length > 1 || (owners.length === 1 && owners[0] !== ctx.owner)) {
        throw new MemoError("account");
      }
    }
    return await startMemoAuth(req, ctx);
  } catch (error) {
    return authFailure(req, error);
  }
}
