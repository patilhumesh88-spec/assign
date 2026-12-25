import { NextResponse } from "next/server";
import { z } from "zod";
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

  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = SimulateRequestSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  const devToken = DEV_AGENT_TOKENS[parsed.data.agentId];
  const baseUrl =
    process.env.UPSTREAM_STRIPE_BASE_URL?.trim() || "http://127.0.0.1:3000";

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

  try {
    const proxyRes = await fetch(`${baseUrl}/api/proxy/refund`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        transactionId: parsed.data.transactionId,
        amountCents: parsed.data.amountCents,
        customerEmail: parsed.data.customerEmail,
        currency: parsed.data.currency,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    const data: unknown = await proxyRes.json();
    return NextResponse.json(data, { status: proxyRes.status });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Simulator failed to reach proxy.",
      },
      { status: 502 }
    );
  }
}
