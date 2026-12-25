import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export interface AuthenticatedAgent {
  id: string;
  agentId: string;
  name: string;
  killed: boolean;
}

export type AgentAuthResult =
  | { ok: true; agent: AuthenticatedAgent }
  | { ok: false; response: NextResponse };

export function hashAgentKey(rawKey: string): string {
  return createHash("sha256").update(rawKey, "utf8").digest("hex");
}

export async function verifyAgentKey(
  request: Request
): Promise<AgentAuthResult> {
  const authHeader = request.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Unauthorized: missing agent Bearer API key." },
        { status: 401 }
      ),
    };
  }

  const rawKey = authHeader.slice("Bearer ".length).trim();
  if (!rawKey) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Unauthorized: empty agent API key." },
        { status: 401 }
      ),
    };
  }

  const keyHash = hashAgentKey(rawKey);
  const agentKey = await prisma.agentKey.findUnique({
    where: { keyHash },
  });

  if (!agentKey || !agentKey.active) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Unauthorized: invalid or inactive agent API key." },
        { status: 401 }
      ),
    };
  }

  return {
    ok: true,
    agent: {
      id: agentKey.id,
      agentId: agentKey.agentId,
      name: agentKey.name,
      killed: agentKey.killed,
    },
  };
}
