import { NextResponse } from "next/server";
import { verifyAdminAuthOrSession } from "@/lib/auth/admin";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const authError = await verifyAdminAuthOrSession(request);
  if (authError) return authError;

  const transactions = await prisma.mockTransaction.findMany({
    orderBy: { amountCents: "asc" },
    include: {
      refunds: {
        orderBy: { createdAt: "desc" },
      },
    },
  });

  return NextResponse.json({ transactions }, { status: 200 });
}
