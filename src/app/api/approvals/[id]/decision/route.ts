import { NextResponse } from "next/server";
import { verifyAdminAuth } from "@/lib/auth/admin";
import { parseJsonBody, zodValidationError } from "@/lib/http";
import { ControlPlaneError } from "@/lib/policy/admin-service";
import { decideApprovalRequest } from "@/lib/policy/approval-service";
import { ApprovalDecisionRequestSchema } from "@/lib/policy/schemas";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const authError = verifyAdminAuth(request);
  if (authError) return authError;

  const { id } = await context.params;
  if (!id || !id.trim()) {
    return NextResponse.json(
      { error: "Approval id parameter is required." },
      { status: 400 }
    );
  }

  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = ApprovalDecisionRequestSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  try {
    const result = await decideApprovalRequest({
      approvalId: id.trim(),
      input: parsed.data,
      actor: "admin-api",
    });

    if (!result.ok) {
      return NextResponse.json(
        {
          error: result.error,
          approval: result.approval,
          executionLog: result.executionLog,
          auditEvent: result.auditEvent,
        },
        { status: result.statusCode }
      );
    }

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof ControlPlaneError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.statusCode }
      );
    }
    console.error("Unexpected approval decision error:", error);
    return NextResponse.json(
      { error: "Failed to process approval decision." },
      { status: 500 }
    );
  }
}
