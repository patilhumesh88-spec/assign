import { NextResponse } from "next/server";
import { RollbackError, rollbackActionById } from "@/lib/snapshot/service";

export const dynamic = "force-dynamic";

export async function POST(
  _request: Request,
  context: { params: Promise<{ actionLogId: string }> }
) {
  const { actionLogId } = await context.params;
  if (!actionLogId || !actionLogId.trim()) {
    return NextResponse.json(
      { error: "actionLogId parameter is required" },
      { status: 400 }
    );
  }

  try {
    const result = await rollbackActionById(actionLogId.trim());
    return NextResponse.json(
      {
        actionLog: result.updatedLog,
        restoredTransactions: result.restoredTransactions,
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
