import { NextResponse } from "next/server";
import { parseJsonBody, zodValidationError } from "@/lib/http";
import { executeMockRefund } from "@/lib/mock-stripe/service";
import { MockRefundRequestSchema } from "@/lib/snapshot/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = MockRefundRequestSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  const transaction = await executeMockRefund(parsed.data);
  if (!transaction) {
    return NextResponse.json(
      { error: `MockTransaction "${parsed.data.transactionId}" not found` },
      { status: 404 }
    );
  }

  return NextResponse.json({ transaction }, { status: 200 });
}
