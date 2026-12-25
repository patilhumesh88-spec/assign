import { NextResponse } from "next/server";
import { z } from "zod";
import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_TTL_SECONDS,
  constantTimeEqual,
  createAdminSessionToken,
  getExpectedAdminSecret,
} from "@/lib/auth/admin";
import { parseJsonBody, zodValidationError } from "@/lib/http";

export const dynamic = "force-dynamic";

const AdminSessionSchema = z.object({
  secret: z.string().trim().min(1, "Admin secret is required"),
});

export async function POST(request: Request) {
  const expectedSecret = getExpectedAdminSecret();
  if (!expectedSecret) {
    return NextResponse.json(
      { error: "Admin secret is not configured." },
      { status: 500 }
    );
  }

  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = AdminSessionSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  if (!constantTimeEqual(expectedSecret, parsed.data.secret)) {
    return NextResponse.json(
      { error: "Invalid admin secret." },
      { status: 401 }
    );
  }

  const token = createAdminSessionToken(expectedSecret);
  const response = NextResponse.json({ authenticated: true }, { status: 200 });
  response.cookies.set(ADMIN_SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: ADMIN_SESSION_TTL_SECONDS,
  });

  return response;
}

export async function DELETE() {
  const response = NextResponse.json({ authenticated: false }, { status: 200 });
  response.cookies.set(ADMIN_SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: 0,
  });
  return response;
}
