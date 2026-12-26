import { NextResponse } from "next/server";
import { parseJsonBody, zodValidationError } from "@/lib/http";
import { verifyMockFlagsAuth } from "@/lib/mock-flags/auth";
import {
  getMockFeatureFlagByKey,
  MockFlagError,
  updateMockFeatureFlag,
} from "@/lib/mock-flags/service";
import { FeatureFlagUpdateRequestSchema } from "@/lib/snapshot/schemas";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ key: string }> }
) {
  const authError = verifyMockFlagsAuth(request);
  if (authError) return authError;

  const { key } = await context.params;
  if (!key || !key.trim()) {
    return NextResponse.json(
      { error: "Feature flag key parameter is required." },
      { status: 400 }
    );
  }

  const flag = await getMockFeatureFlagByKey(key.trim());
  if (!flag) {
    return NextResponse.json(
      { error: `MockFeatureFlag "${key}" not found.` },
      { status: 404 }
    );
  }

  return NextResponse.json({ flag }, { status: 200 });
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ key: string }> }
) {
  const authError = verifyMockFlagsAuth(request);
  if (authError) return authError;

  const { key } = await context.params;
  if (!key || !key.trim()) {
    return NextResponse.json(
      { error: "Feature flag key parameter is required." },
      { status: 400 }
    );
  }

  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = FeatureFlagUpdateRequestSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  try {
    const flag = await updateMockFeatureFlag({
      key: key.trim(),
      enabled: parsed.data.enabled,
      rolloutPercent: parsed.data.rolloutPercent,
    });
    return NextResponse.json({ flag }, { status: 200 });
  } catch (error) {
    if (error instanceof MockFlagError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.statusCode }
      );
    }
    console.error("Unexpected mock-flags PUT error:", error);
    return NextResponse.json(
      { error: "Failed to update feature flag." },
      { status: 500 }
    );
  }
}
