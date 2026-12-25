import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const logs = await prisma.actionLog.findMany({
    orderBy: { createdAt: "desc" },
    include: { snapshots: true },
    take: 100,
  });

  return NextResponse.json({ logs }, { status: 200 });
}
