import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

const DEV_FALLBACK_SECRET = "rg_upstream_dev_secret";

export function getExpectedUpstreamSecret(): string | null {
  const configured = process.env.UPSTREAM_STRIPE_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV !== "production") return DEV_FALLBACK_SECRET;
  return null;
}

export function verifyMockStripeAuth(request: Request): NextResponse | null {
  const expected = getExpectedUpstreamSecret();
  if (!expected) {
    return NextResponse.json(
      { error: "Upstream secret is not configured." },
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
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");

  if (
    expectedBuf.length !== providedBuf.length ||
    !timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return NextResponse.json(
      { error: "Unauthorized: invalid Bearer token" },
      { status: 401 }
    );
  }

  return null;
}
