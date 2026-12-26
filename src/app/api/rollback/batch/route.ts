import { NextResponse } from "next/server";
import { verifyAdminAuth } from "@/lib/auth/admin";
import { parseJsonBody, zodValidationError } from "@/lib/http";
import { recordRollbackAudit } from "@/lib/policy/admin-service";
import { RollbackBatchRequestSchema } from "@/lib/snapshot/schemas";
import { RollbackError, rollbackAllForAgent } from "@/lib/snapshot/service";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const authError = verifyAdminAuth(request);
  if (authError) return authError;

  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = RollbackBatchRequestSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  try {
    const result = await rollbackAllForAgent(parsed.data.agentId);
    await recordRollbackAudit({
      actor: "admin-api",
      details: {
        mode: "BATCH",
        agentId: result.agentId,
        rolledBackCount: result.rolledBackCount,
        actionLogIds: result.actionLogIds,
        restoredIds: [
          ...result.restoredTransactions.map((t) => t.id),
          ...result.restoredFlags.map((f) => f.key),
        ],
        failedCount: result.failed.length,
      },
    });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof RollbackError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.statusCode }
      );
    }
    console.error("Unexpected batch rollback error:", error);
    return NextResponse.json(
      { error: "Failed to batch roll back agent actions" },
      { status: 500 }
    );
  }
}
