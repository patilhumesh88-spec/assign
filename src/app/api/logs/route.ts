import { NextResponse } from "next/server";
import { verifyAdminAuthOrSession } from "@/lib/auth/admin";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const authError = await verifyAdminAuthOrSession(request);
  if (authError) return authError;

  const { searchParams } = new URL(request.url);
  const rawLimit = Number(searchParams.get("limit") ?? "50");
  const limit =
    Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100
      ? rawLimit
      : 50;
  const cursor = searchParams.get("cursor")?.trim() || null;

  const [rows, totalCount, controlEvents] = await Promise.all([
    prisma.actionLog.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: { snapshots: true },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    }),
    prisma.actionLog.count(),
    prisma.controlPlaneAudit.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 50,
    }),
  ]);

  const hasMore = rows.length > limit;
  const logs = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? (logs[logs.length - 1]?.id ?? null) : null;

  return NextResponse.json(
    { logs, nextCursor, totalCount, controlEvents },
    { status: 200 }
  );
}
