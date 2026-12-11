import { NextRequest, NextResponse } from "next/server";
import { requireValidSession } from "@/lib/auth/apiGuard";
import { parseExpenseText } from "@/lib/expenses/parser";

const MAX_PARSE_TEXT_LENGTH = 20_000;

export async function POST(req: NextRequest) {
  const auth = await requireValidSession();
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    const text = String(body.text || "");
    if (!text.trim()) {
      return NextResponse.json({ error: "Text is required" }, { status: 400 });
    }
    if (text.length > MAX_PARSE_TEXT_LENGTH) {
      return NextResponse.json({ error: "Text is too long" }, { status: 413 });
    }

    const draft = parseExpenseText(text);
    return NextResponse.json({ draft });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Parsing failed";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
