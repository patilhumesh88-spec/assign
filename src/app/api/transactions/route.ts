import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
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
