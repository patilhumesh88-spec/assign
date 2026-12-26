import { NextResponse } from "next/server";
import { verifyAdminAuthOrSession } from "@/lib/auth/admin";
import { parseJsonBody, zodValidationError } from "@/lib/http";
import { runHistoricalPolicyReplay } from "@/lib/policy/admin-service";
import { PolicyReplayRequestSchema } from "@/lib/policy/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const authError = await verifyAdminAuthOrSession(request);
  if (authError) return authError;

  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = PolicyReplayRequestSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  const report = await runHistoricalPolicyReplay(parsed.data);
  return NextResponse.json(report, { status: 200 });
}
