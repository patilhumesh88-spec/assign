import { NextResponse } from "next/server";
import { verifyAdminAuth } from "@/lib/auth/admin";
import { parseJsonBody, zodValidationError } from "@/lib/http";
import {
  ControlPlaneError,
  toggleKillSwitchWithAudit,
} from "@/lib/policy/admin-service";
import { KillSwitchRequestSchema } from "@/lib/policy/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const authError = verifyAdminAuth(request);
  if (authError) return authError;

  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = KillSwitchRequestSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  try {
    const result = await toggleKillSwitchWithAudit({
      input: parsed.data,
      actor: "admin-api",
    });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof ControlPlaneError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.statusCode }
      );
    }
    console.error("Unexpected kill switch error:", error);
    return NextResponse.json(
      { error: "Failed to toggle kill switch" },
      { status: 500 }
    );
  }
}
