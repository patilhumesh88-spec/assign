import { NextResponse } from "next/server";
import { verifyAdminAuth } from "@/lib/auth/admin";
import { prisma } from "@/lib/db";
import { parseJsonBody, zodValidationError } from "@/lib/http";
import { updatePolicyWithAudit } from "@/lib/policy/admin-service";
import { PolicyUpdateSchema } from "@/lib/policy/schemas";

export const dynamic = "force-dynamic";

export async function GET() {
  const rule = await prisma.policyRule.findFirst({
    where: { active: true },
    orderBy: { id: "asc" },
  });

  if (!rule) {
    return NextResponse.json(
      { error: "No active PolicyRule found in database" },
      { status: 404 }
    );
  }

  return NextResponse.json({ rule }, { status: 200 });
}

export async function PATCH(request: Request) {
  const authError = verifyAdminAuth(request);
  if (authError) return authError;

  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = PolicyUpdateSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  const { rule, auditEvent } = await updatePolicyWithAudit({
    input: parsed.data,
    actor: "admin-api",
  });

  return NextResponse.json({ rule, auditEvent }, { status: 200 });
}
