import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { parseJsonBody, zodValidationError } from "@/lib/http";
import { PolicyUpdateSchema } from "@/lib/policy/schemas";

export const dynamic = "force-dynamic";

export async function GET() {
  const rule =
    (await prisma.policyRule.findFirst({ where: { active: true } })) ??
    (await prisma.policyRule.findFirst());

  if (!rule) {
    return NextResponse.json(
      { error: "No PolicyRule found in database" },
      { status: 404 }
    );
  }

  return NextResponse.json({ rule }, { status: 200 });
}

export async function PATCH(request: Request) {
  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = PolicyUpdateSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  const existing =
    (await prisma.policyRule.findFirst({ where: { active: true } })) ??
    (await prisma.policyRule.findFirst());

  const rule = existing
    ? await prisma.policyRule.update({
        where: { id: existing.id },
        data: {
          maxRefundCents: parsed.data.maxRefundCents,
          maxActionsPerMinute: parsed.data.maxActionsPerMinute,
          active: true,
        },
      })
    : await prisma.policyRule.create({
        data: {
          name: "default-refund-guard",
          maxRefundCents: parsed.data.maxRefundCents,
          maxActionsPerMinute: parsed.data.maxActionsPerMinute,
          active: true,
        },
      });

  return NextResponse.json({ rule }, { status: 200 });
}
