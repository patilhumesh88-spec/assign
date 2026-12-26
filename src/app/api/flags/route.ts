import { NextResponse } from "next/server";
import { verifyAdminAuthOrSession } from "@/lib/auth/admin";
import { listMockFeatureFlags } from "@/lib/mock-flags/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const authError = await verifyAdminAuthOrSession(request);
  if (authError) return authError;

  const flags = await listMockFeatureFlags();
  return NextResponse.json({ flags }, { status: 200 });
}
