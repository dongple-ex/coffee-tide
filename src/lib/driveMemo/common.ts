import "server-only";

import { createHash, createHmac } from "node:crypto";

const statuses = {
  disabled: 403,
  auth: 401,
  account: 403,
  expired: 401,
  scope: 403,
  conflict: 409,
  permission: 403,
  quota: 507,
  retry: 503,
  invalid: 400,
  unavailable: 503,
} as const;

export class MemoError extends Error {
  constructor(
    readonly code: keyof typeof statuses,
    readonly status: number = statuses[code],
    readonly detail?: "sharing" | "inherited" | "missing" | "signature",
  ) {
    super(code);
  }
}

export function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function signature(...parts: string[]): string {
  const secret = process.env.INTEGRATION_ENCRYPTION_SECRET || process.env.SESSION_ENCRYPTION_SECRET;
  if (!secret) {
    throw new MemoError("unavailable");
  }
  return createHmac("sha256", secret).update(JSON.stringify(["ct-drive-memo/v1", ...parts])).digest("base64url");
}
