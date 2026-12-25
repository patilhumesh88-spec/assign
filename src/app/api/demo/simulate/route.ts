import { NextResponse } from "next/server";
import { z } from "zod";
import { POST as proxyRefundPost } from "@/app/api/proxy/refund/route";
import { verifyAdminAuthOrSession } from "@/lib/auth/admin";
import { parseJsonBody, zodValidationError } from "@/lib/http";

export const dynamic = "force-dynamic";

const DEV_AGENT_TOKENS: Record<string, string> = {
  "support-agent-01": "rg_agent_support_01",
  "rogue-agent-01": "rg_agent_rogue_01",
  "rogue-loop-01": "rg_agent_loop_01",
};

const SimulateRequestSchema = z.object({
  agentId: z
    .enum(["support-agent-01", "rogue-agent-01", "rogue-loop-01"])
    .default("support-agent-01"),
  transactionId: z.string().trim().min(1),
  amountCents: z.number().int().positive(),
  customerEmail: z.string().trim().email(),
  currency: z.string().trim().min(3).max(10).default("USD"),
  simulateError: z.enum(["timeout", "500"]).optional(),
  idempotencyKey: z.string().trim().min(1).optional(),
});

export async function POST(request: Request) {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json(
      { error: "Simulator endpoint is disabled in production." },
      { status: 403 }
    );
  }

  const authError = await verifyAdminAuthOrSession(request);
  if (authError) return authError;

  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = SimulateRequestSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  const devToken = DEV_AGENT_TOKENS[parsed.data.agentId];
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${devToken}`,
  };
  if (parsed.data.simulateError) {
    headers["X-Mock-Simulate-Error"] = parsed.data.simulateError;
  }
  if (parsed.data.idempotencyKey) {
    headers["Idempotency-Key"] = parsed.data.idempotencyKey;
  }

  const proxyRequest = new Request("http://127.0.0.1:3000/api/proxy/refund", {
    method: "POST",
    headers,
    body: JSON.stringify({
      transactionId: parsed.data.transactionId,
      amountCents: parsed.data.amountCents,
      customerEmail: parsed.data.customerEmail,
      currency: parsed.data.currency,
    }),
  });

  return proxyRefundPost(proxyRequest);
}
