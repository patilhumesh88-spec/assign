import { NextResponse } from "next/server";
import { constantTimeEqual } from "@/lib/auth/admin";

const DEV_FALLBACK_FLAGS_SECRET = "rg_upstream_flags_dev_secret";

export function getExpectedFlagsSecret(): string | null {
  const configured = process.env.UPSTREAM_FLAGS_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV !== "production") return DEV_FALLBACK_FLAGS_SECRET;
  return null;
}

export function verifyMockFlagsAuth(request: Request): NextResponse | null {
  const expected = getExpectedFlagsSecret();
  if (!expected) {
    return NextResponse.json(
      { error: "Upstream feature flag secret is not configured." },
      { status: 500 }
    );
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return NextResponse.json(
      { error: "Unauthorized: missing Bearer token" },
      { status: 401 }
    );
  }

  const provided = authHeader.slice("Bearer ".length).trim();
  if (!constantTimeEqual(expected, provided)) {
    return NextResponse.json(
      { error: "Unauthorized: invalid Bearer token" },
      { status: 401 }
    );
  }

  return null;
}
