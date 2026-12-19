import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SESSION_COOKIE } from "./cookieNames";
import { encryptSession } from "./session";

vi.mock("@/lib/supabase/config", () => ({ getSupabasePublicConfig: () => null }));

import proxy from "@/proxy";

const INTENTIONALLY_PUBLIC_ROUTES = new Set([
  "src/app/api/auth/signin/route.ts",
  "src/app/api/auth/signout/route.ts",
  "src/app/api/auth/google/callback/route.ts",
  "src/app/api/auth/outlook/callback/route.ts",
  "src/app/api/briefing/daily/route.ts",
  "src/app/api/calendar/events/route.ts",
  "src/app/api/integrations/trading/notifications/route.ts",
  "src/app/api/spark/ingest/route.ts",
  "src/app/api/telegram/webhook/route.ts",
]);

const AUTH_GUARD_PATTERN =
  /\b(requireValidSession|requireSignedInUser|requireSupabaseUser|resolveIdentity|readSession|readSessionWithIntegrations|cloudToolRequestContext|requireCompanionContext|requireAffectionContext|makePathConnectionHandler|getCloudIdentity|createServerSupabaseClient)\b/;

function collectRouteFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectRouteFiles(full));
    else if (entry.name === "route.ts") out.push(full);
  }
  return out;
}

describe("proxy session verification & API auth coverage", () => {
  it("rejects forged dummy tp_session cookies in proxy.ts", async () => {
    const req = new NextRequest("https://example.com/api/news/custom", {
      headers: { cookie: `${SESSION_COOKIE}=forged-dummy-cookie` },
    });
    const res = await proxy(req);
    expect(res.status).toBe(401);
  });

  it("allows validly encrypted tp_session cookies in proxy.ts", async () => {
    const valid = encryptSession({
      userEmail: "guest@coffeetide.dongple.kr",
      createdAt: new Date().toISOString(),
    });
    const req = new NextRequest("https://example.com/api/news/custom", {
      headers: { cookie: `${SESSION_COOKIE}=${valid}` },
    });
    const res = await proxy(req);
    expect(res.status).toBe(200);
  });

  it("ensures every non-public API route enforces authentication", () => {
    const root = process.cwd();
    const routes = collectRouteFiles(path.join(root, "src", "app", "api"));
    expect(routes.length).toBeGreaterThanOrEqual(90);

    const missing: string[] = [];
    for (const file of routes) {
      const rel = path.relative(root, file).replace(/\\/g, "/");
      if (INTENTIONALLY_PUBLIC_ROUTES.has(rel)) continue;
      const source = fs.readFileSync(file, "utf8");
      if (!AUTH_GUARD_PATTERN.test(source)) {
        missing.push(rel);
      }
    }
    expect(missing).toEqual([]);
  });

  it("allows stateless signed webhook paths while blocking neighboring routes", async () => {
    const allowed = await proxy(
      new NextRequest("https://example.com/api/integrations/trading/notifications")
    );
    expect(allowed.status).toBe(200);

    const blocked = await proxy(
      new NextRequest("https://example.com/api/integrations/trading/other")
    );
    expect(blocked.status).toBe(401);
  });
});
