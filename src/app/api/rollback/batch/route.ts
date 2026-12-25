import { NextResponse } from "next/server";
import { parseJsonBody, zodValidationError } from "@/lib/http";
import { RollbackBatchRequestSchema } from "@/lib/snapshot/schemas";
import { RollbackError, rollbackAllForAgent } from "@/lib/snapshot/service";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = RollbackBatchRequestSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  try {
    const result = await rollbackAllForAgent(parsed.data.agentId);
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
