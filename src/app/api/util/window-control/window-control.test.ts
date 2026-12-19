import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { requireSignedInUserMock } = vi.hoisted(() => ({
  requireSignedInUserMock: vi.fn(),
}));

vi.mock("@/lib/auth/apiGuard", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/apiGuard")>("@/lib/auth/apiGuard");
  return {
    ...actual,
    requireSignedInUser: requireSignedInUserMock,
  };
});

import { POST, validateWindowPayload } from "./route";

describe("window-control validation", () => {
  const originalVercel = process.env.VERCEL;

  beforeEach(() => {
    requireSignedInUserMock.mockReset();
    delete process.env.VERCEL;
  });

  afterEach(() => {
    if (originalVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = originalVercel;
  });

  it("rejects unauthenticated requests with 401", async () => {
    requireSignedInUserMock.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(
      new NextRequest("http://localhost/api/util/window-control", {
        method: "POST",
        body: JSON.stringify({ action: "minimize", marker: "0123456789abcdef0123456789abcdef" }),
      })
    );
    expect(res.status).toBe(401);
  });

  it("rejects cloud deployments with 403", async () => {
    process.env.VERCEL = "1";
    requireSignedInUserMock.mockResolvedValue({
      ok: true,
      user: { id: "user-1" },
      supabase: {},
    });
    const res = await POST(
      new NextRequest("http://localhost/api/util/window-control", {
        method: "POST",
        body: JSON.stringify({ action: "minimize", marker: "0123456789abcdef0123456789abcdef" }),
      })
    );
    expect(res.status).toBe(403);
  });
  it("validates correct minimize payload", () => {
    const valid = validateWindowPayload({
      action: "minimize",
      marker: "0123456789abcdef0123456789abcdef",
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.action).toBe("minimize");
      expect(valid.marker).toBe("0123456789abcdef0123456789abcdef");
    }
  });

  it("validates correct restore payload", () => {
    const valid = validateWindowPayload({
      action: "restore",
      marker: "fedcba9876543210fedcba9876543210",
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.action).toBe("restore");
    }
  });

  it("rejects invalid action", () => {
    const invalid = validateWindowPayload({
      action: "maximize",
      marker: "0123456789abcdef0123456789abcdef",
    });
    expect(invalid.ok).toBe(false);
  });

  it("rejects invalid marker format", () => {
    const invalidShort = validateWindowPayload({
      action: "minimize",
      marker: "1234",
    });
    expect(invalidShort.ok).toBe(false);

    const invalidChars = validateWindowPayload({
      action: "minimize",
      marker: "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz",
    });
    expect(invalidChars.ok).toBe(false);
  });
});
