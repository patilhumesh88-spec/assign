import { NextResponse } from "next/server";
import { z } from "zod";
import { POST as proxyFlagsPost } from "@/app/api/proxy/flags/[key]/route";
import { verifyAdminAuthOrSession } from "@/lib/auth/admin";
import { parseJsonBody, zodValidationError } from "@/lib/http";

export const dynamic = "force-dynamic";

const DEV_AGENT_TOKENS: Record<string, string> = {
  "support-agent-01": "rg_agent_support_01",
  "rogue-agent-01": "rg_agent_rogue_01",
  "rogue-loop-01": "rg_agent_loop_01",
};

const SimulateFlagSchema = z.object({
  agentId: z
    .enum(["support-agent-01", "rogue-agent-01", "rogue-loop-01"])
    .default("support-agent-01"),
  key: z.string().trim().min(1),
  enabled: z.boolean(),
  rolloutPercent: z.number().int().min(0).max(100),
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

  const parsed = SimulateFlagSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  const devToken = DEV_AGENT_TOKENS[parsed.data.agentId];
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${devToken}`,
  };
  if (parsed.data.idempotencyKey) {
    headers["Idempotency-Key"] = parsed.data.idempotencyKey;
  }

  const proxyRequest = new Request(
    `http://127.0.0.1:3000/api/proxy/flags/${encodeURIComponent(parsed.data.key)}`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        enabled: parsed.data.enabled,
        rolloutPercent: parsed.data.rolloutPercent,
      }),
    }
  );

  return proxyFlagsPost(proxyRequest, {
    params: Promise.resolve({ key: parsed.data.key }),
  });
}
