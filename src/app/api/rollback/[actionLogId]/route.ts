import { NextResponse } from "next/server";
import { verifyAdminAuth } from "@/lib/auth/admin";
import { recordRollbackAudit } from "@/lib/policy/admin-service";
import { RollbackError, rollbackActionById } from "@/lib/snapshot/service";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ actionLogId: string }> }
) {
  const authError = verifyAdminAuth(request);
  if (authError) return authError;

  const { actionLogId } = await context.params;
  if (!actionLogId || !actionLogId.trim()) {
    return NextResponse.json(
      { error: "actionLogId parameter is required" },
      { status: 400 }
    );
  }

  try {
    const result = await rollbackActionById(actionLogId.trim());
    await recordRollbackAudit({
      actor: "admin-api",
      details: {
        mode: "SINGLE",
        actionLogId: result.updatedLog.id,
        agentId: result.updatedLog.agentId,
        restoredIds: [
          ...result.restoredTransactions.map((t) => t.id),
          ...result.restoredFlags.map((f) => f.key),
        ],
      },
    });
    return NextResponse.json(
      {
        actionLog: result.updatedLog,
        restoredTransactions: result.restoredTransactions,
        restoredFlags: result.restoredFlags,
      },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof RollbackError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.statusCode }
      );
    }
    console.error("Unexpected rollback error:", error);
    return NextResponse.json(
      { error: "Failed to roll back action" },
      { status: 500 }
    );
  }
}
