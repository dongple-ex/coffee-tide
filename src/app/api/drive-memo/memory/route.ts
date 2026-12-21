import { NextRequest, NextResponse } from "next/server";
import { requireSignedInUser } from "@/lib/auth/apiGuard";
import { MemoError } from "@/lib/driveMemo/common";
import { memoContext } from "@/lib/driveMemo/context";
import { memoryVersion, readMemo, saveMemo } from "@/lib/driveMemo/memo";
import { changeConsent, memoryState } from "@/lib/driveMemo/memoryConsent";
import { visibleMemories } from "@/lib/driveMemo/memoryDocument";
import { checkOrigin } from "@/lib/driveMemo/oauth";

const headers = { "Cache-Control": "private, no-store", "Vary": "Cookie" };

function failure(error: unknown) {
  const reason = error instanceof MemoError ? error : new MemoError("unavailable");
  return NextResponse.json({ error: reason.code }, { headers, status: reason.status });
}

export async function GET() {
  try {
    const ctx = await memoContext(await requireSignedInUser());
    const { status, grant, raw } = await memoryState(ctx);
    let version: string | null = null;
    if (status.enabled && grant) {
      try {
        version = await memoryVersion(ctx, { epoch: status.epoch, raw, connection: grant.connection });
      } catch (error) {
        if (error instanceof MemoError && error.code === "permission") {
          return NextResponse.json({ ...status, version: null, readBlocked: true }, { headers });
        }
        throw error;
      }
    }
    return NextResponse.json({ ...status, version }, { headers });
  } catch (error) {
    return failure(error);
  }
}

async function handle(req: NextRequest, writing: boolean) {
  try {
    checkOrigin(req);
    if (req.headers.get("x-coffeetide-memo") !== "1" ||
        req.headers.get("content-type")?.split(";")[0] !== "application/json" ||
        Number(req.headers.get("content-length")) > 4096) {
      throw new MemoError("invalid");
    }
    const input = await req.json().catch(() => null);
    const keys = ["owner", "connection", "epoch",
      ...(writing ? ["ticket", "version", "selection", "approved"] : ["action"])];
    if (!input || typeof input !== "object" || Object.keys(input).length !== keys.length ||
        !keys.every(key => Object.hasOwn(input, key))) {
      throw new MemoError("invalid");
    }

    const ctx = await memoContext(await requireSignedInUser());
    if (input.owner !== ctx.owner) { throw new MemoError("account"); }
    const { status, raw, grant } = await memoryState(ctx);
    if (input.epoch !== status.epoch) { throw new MemoError("conflict"); }
    if (input.connection !== status.connection) { throw new MemoError("expired"); }
    if (!writing && input.action !== "read") {
      if (input.action !== "enable" && input.action !== "disable") { throw new MemoError("invalid"); }
      const enabled = input.action === "enable";
      if (enabled === status.enabled) { throw new MemoError("conflict"); }
      return NextResponse.json(await changeConsent(ctx, raw, grant, enabled), { headers });
    }
    if (!grant) { throw new MemoError("expired"); }
    if (!status.enabled || !raw) { throw new MemoError("permission"); }
    const access = { epoch: status.epoch, raw, connection: grant.connection };
    const result = writing ? await saveMemo(ctx, input, access) : await readMemo(ctx, access);
    if (!result.connected || result.connection !== grant.connection) { throw new MemoError("expired"); }
    const now = Date.now();
    const items = visibleMemories(result.text, status.epoch, now);
    return NextResponse.json({ ...status, items, ticket: result.ticket, version: result.version, now }, { headers });
  } catch (error) {
    return failure(error);
  }
}

export function POST(req: NextRequest) {
  return handle(req, false);
}

export function PUT(req: NextRequest) {
  return handle(req, true);
}
