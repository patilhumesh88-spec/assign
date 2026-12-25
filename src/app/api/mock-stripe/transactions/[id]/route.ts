import { NextResponse } from "next/server";
import { verifyMockStripeAuth } from "@/lib/mock-stripe/auth";
import { getMockTransactionById } from "@/lib/mock-stripe/service";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const authError = verifyMockStripeAuth(request);
  if (authError) return authError;

  const { id } = await context.params;
  if (!id || !id.trim()) {
    return NextResponse.json(
      { error: "Transaction id parameter is required" },
      { status: 400 }
    );
  }

  const transaction = await getMockTransactionById(id.trim());
  if (!transaction) {
    return NextResponse.json(
      { error: `MockTransaction "${id}" not found` },
      { status: 404 }
    );
  }

  return NextResponse.json({ transaction }, { status: 200 });
}
