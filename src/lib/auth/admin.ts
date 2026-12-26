import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";

const DEV_FALLBACK_ADMIN_SECRET = "rg_admin_dev_secret";

export const ADMIN_SESSION_COOKIE = "rg_admin_session";
export const ADMIN_SESSION_TTL_SECONDS = 12 * 60 * 60;

export function getExpectedAdminSecret(): string | null {
  const configured = process.env.ADMIN_API_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV !== "production") return DEV_FALLBACK_ADMIN_SECRET;
  return null;
}

export function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function createAdminSessionToken(
  secret: string,
  nowMs: number = Date.now()
): string {
  const expiresAtMs = nowMs + ADMIN_SESSION_TTL_SECONDS * 1000;
  const nonce = randomBytes(16).toString("hex");
  const payload = `${expiresAtMs}.${nonce}`;
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyAdminSessionToken(
  token: string | undefined | null,
  nowMs: number = Date.now()
): boolean {
  const expectedSecret = getExpectedAdminSecret();
  if (!expectedSecret || !token) return false;

  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [expiresAtStr, nonce, providedSig] = parts;
  if (!expiresAtStr || !nonce || !providedSig) return false;

  const expiresAtMs = Number(expiresAtStr);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
    return false;
  }

  const payload = `${expiresAtStr}.${nonce}`;
  const expectedSig = createHmac("sha256", expectedSecret)
    .update(payload)
    .digest("base64url");

  return constantTimeEqual(expectedSig, providedSig);
}

function parseCookieHeader(
  cookieHeader: string | null,
  cookieName: string
): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name === cookieName) {
      try {
        return decodeURIComponent(part.slice(eqIdx + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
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

  if (!constantTimeEqual(expected, provided)) {
    return NextResponse.json(
      { error: "Unauthorized: invalid admin credentials." },
      { status: 401 }
    );
  }

  return null;
}

export async function verifyAdminSession(): Promise<boolean> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(ADMIN_SESSION_COOKIE)?.value;
    return verifyAdminSessionToken(token);
  } catch {
    return false;
  }
}

export async function verifyAdminAuthOrSession(
  request: Request
): Promise<NextResponse | null> {
  const expected = getExpectedAdminSecret();
  if (!expected) {
    return NextResponse.json(
      { error: "Admin secret is not configured." },
      { status: 500 }
    );
  }

  const authHeader = request.headers.get("authorization");
  const xAdminHeader = request.headers.get("x-admin-secret");
  if (authHeader !== null || xAdminHeader !== null) {
    return verifyAdminAuth(request);
  }

  const headerCookieToken = parseCookieHeader(
    request.headers.get("cookie"),
    ADMIN_SESSION_COOKIE
  );
  if (headerCookieToken && verifyAdminSessionToken(headerCookieToken)) {
    return null;
  }

  if (await verifyAdminSession()) {
    return null;
  }

  return NextResponse.json(
    { error: "Unauthorized: admin session or credentials required." },
    { status: 401 }
  );
}
