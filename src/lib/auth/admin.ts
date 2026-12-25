import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

const DEV_FALLBACK_ADMIN_SECRET = "rg_admin_dev_secret";

export function getExpectedAdminSecret(): string | null {
  const configured = process.env.ADMIN_API_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV !== "production") return DEV_FALLBACK_ADMIN_SECRET;
  return null;
}

export function verifyAdminAuth(request: Request): NextResponse | null {
  const expected = getExpectedAdminSecret();
  if (!expected) {
    return NextResponse.json(
      { error: "Admin secret is not configured." },
      { status: 500 }
    );
  }

  const authHeader = request.headers.get("authorization");
  const bearerToken = authHeader?.startsWith("Bearer ")
    ? authHeader.slice("Bearer ".length).trim()
    : null;
  const headerToken = request.headers.get("x-admin-secret")?.trim() || null;
  const provided = bearerToken ?? headerToken;

  if (!provided) {
    return NextResponse.json(
      { error: "Unauthorized: missing admin credentials." },
      { status: 401 }
    );
  }

  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");

  if (
    expectedBuf.length !== providedBuf.length ||
    !timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return NextResponse.json(
      { error: "Unauthorized: invalid admin credentials." },
      { status: 401 }
    );
  }

  return null;
}
