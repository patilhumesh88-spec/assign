import { NextResponse } from "next/server";
import { verifyAdminAuthOrSession } from "@/lib/auth/admin";
import { listApprovalRequests } from "@/lib/policy/approval-service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const authError = await verifyAdminAuthOrSession(request);
  if (authError) return authError;

  const approvals = await listApprovalRequests(50);
  return NextResponse.json({ approvals }, { status: 200 });
}
