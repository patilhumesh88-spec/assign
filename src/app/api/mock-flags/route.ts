import { NextResponse } from "next/server";
import { verifyMockFlagsAuth } from "@/lib/mock-flags/auth";
import { listMockFeatureFlags } from "@/lib/mock-flags/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const authError = verifyMockFlagsAuth(request);
  if (authError) return authError;

  const flags = await listMockFeatureFlags();
  return NextResponse.json({ flags }, { status: 200 });
}
