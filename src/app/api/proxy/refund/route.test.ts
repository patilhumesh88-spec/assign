import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as killSwitchPost } from "@/app/api/kill-switch/route";
import { PATCH as policyPatch } from "@/app/api/policy/route";
import { POST as proxyRefundPost } from "@/app/api/proxy/refund/route";
import { getExpectedAdminSecret } from "@/lib/auth/admin";
import { hashAgentKey } from "@/lib/auth/agent";
import { prisma } from "@/lib/db";

describe("Phase B Proxy & Control Plane Security", () => {
  const createdAgentIds: string[] = [];
  const createdAuditIds: string[] = [];

  function newId(prefix: string) {
    return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  }

  async function seedTestAgentKey(agentId: string, rawKey: string) {
    createdAgentIds.push(agentId);
    await prisma.agentKey.create({
      data: {
        agentId,
        name: `Test ${agentId}`,
        keyHash: hashAgentKey(rawKey),
        active: true,
        killed: false,
      },
    });
  }

  function adminSecret(): string {
    return getExpectedAdminSecret() ?? "rg_admin_dev_secret";
  }

  beforeEach(async () => {
    await prisma.policyRule.upsert({
      where: { name: "default-refund-guard" },
      update: {
        maxRefundCents: 15000,
        maxActionsPerMinute: 5,
        maxRollingSpendCents: 30000,
        rollingWindowMinutes: 60,
        globalKillSwitch: false,
        active: true,
      },
      create: {
        name: "default-refund-guard",
        maxRefundCents: 15000,
        maxActionsPerMinute: 5,
        maxRollingSpendCents: 30000,
        rollingWindowMinutes: 60,
        globalKillSwitch: false,
        active: true,
      },
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    if (createdAgentIds.length > 0) {
      await prisma.actionLog.deleteMany({
        where: { agentId: { in: createdAgentIds } },
      });
      await prisma.agentKey.deleteMany({
        where: { agentId: { in: createdAgentIds } },
      });
      createdAgentIds.length = 0;
    }
    if (createdAuditIds.length > 0) {
      await prisma.controlPlaneAudit.deleteMany({
        where: { id: { in: createdAuditIds } },
      });
      createdAuditIds.length = 0;
    }
    await prisma.policyRule.upsert({
      where: { name: "default-refund-guard" },
      update: {
        maxRefundCents: 15000,
        maxActionsPerMinute: 5,
        maxRollingSpendCents: 30000,
        rollingWindowMinutes: 60,
        globalKillSwitch: false,
        active: true,
      },
      create: {
        name: "default-refund-guard",
        maxRefundCents: 15000,
        maxActionsPerMinute: 5,
        maxRollingSpendCents: 30000,
        rollingWindowMinutes: 60,
        globalKillSwitch: false,
        active: true,
      },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("rejects missing or invalid agent Bearer keys with 401 and ignores body-supplied agentId", async () => {
    const missingAuth = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agentId: "spoofed-agent",
          transactionId: "txn_rg_04",
          amountCents: 2500,
          customerEmail: "lucas.meyer@cloudnine.app",
        }),
      })
    );
    expect(missingAuth.status).toBe(401);

    const invalidAuth = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer rg_invalid_key",
        },
        body: JSON.stringify({
          transactionId: "txn_rg_04",
          amountCents: 2500,
          customerEmail: "lucas.meyer@cloudnine.app",
        }),
      })
    );
    expect(invalidAuth.status).toBe(401);

    const realAgentId = newId("auth_agent");
    const rawKey = newId("raw_key");
    await seedTestAgentKey(realAgentId, rawKey);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            transaction: {
              id: "txn_rg_04",
              customerEmail: "lucas.meyer@cloudnine.app",
              currency: "USD",
              amountCents: 6000,
              refundedCents: 0,
              status: "PAID",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            refund: {
              id: "ref_spoof_check",
              transactionId: "txn_rg_04",
              amountCents: 2500,
              idempotencyKey: "k1",
            },
            transaction: { id: "txn_rg_04", status: "PARTIALLY_REFUNDED" },
            idempotentReplay: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );
    vi.stubGlobal("fetch", fetchMock);

    const res = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
        },
        body: JSON.stringify({
          agentId: "spoofed-agent-id",
          transactionId: "txn_rg_04",
          amountCents: 2500,
          customerEmail: "lucas.meyer@cloudnine.app",
        }),
      })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { agentId: string; actionLogId: string };
    expect(body.agentId).toBe(realAgentId);

    const storedLog = await prisma.actionLog.findUniqueOrThrow({
      where: { id: body.actionLogId },
    });
    expect(storedLog.agentId).toBe(realAgentId);
    expect(storedLog.httpStatus).toBe(200);
    expect(storedLog.upstreamStatus).toBe(200);
  });

  it("blocks mismatched customerEmail with 403 BLOCKED_OWNERSHIP without leaking victim email", async () => {
    const agentId = newId("idor_agent");
    const rawKey = newId("raw_key");
    await seedTestAgentKey(agentId, rawKey);

    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          transaction: {
            id: "txn_rg_03",
            customerEmail: "priya.patel@brightlabs.dev",
            currency: "USD",
            amountCents: 4500,
            refundedCents: 0,
            status: "PAID",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
        },
        body: JSON.stringify({
          transactionId: "txn_rg_03",
          amountCents: 4500,
          customerEmail: "attacker@evil.io",
        }),
      })
    );

    expect(res.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1); // Never reached POST /refund

    const body = (await res.json()) as {
      decision: string;
      reason: string;
      actionLogId: string;
    };
    expect(body.decision).toBe("BLOCKED_OWNERSHIP");
    expect(body.reason).not.toContain("priya.patel@brightlabs.dev");

    const log = await prisma.actionLog.findUniqueOrThrow({
      where: { id: body.actionLogId },
    });
    expect(log.upstreamStatus).toBeNull();
    expect(log.idempotencyKey).toBeNull();
  });

  it("allows retrying the same Idempotency-Key after UPSTREAM_TIMEOUT and replays terminal 200 via X-Idempotent-Replay", async () => {
    const agentId = newId("retry_agent");
    const rawKey = newId("raw_key");
    const idemKey = newId("idem");
    await seedTestAgentKey(agentId, rawKey);

    const fetchMock = vi
      .fn()
      // Attempt 1: GET metadata succeeds, POST refund times out
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            transaction: {
              id: "txn_rg_04",
              customerEmail: "lucas.meyer@cloudnine.app",
              currency: "USD",
              amountCents: 6000,
              refundedCents: 0,
              status: "PAID",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"))
      // Attempt 2 (same Idempotency-Key): GET metadata succeeds, POST refund succeeds via upstream replay
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            transaction: {
              id: "txn_rg_04",
              customerEmail: "lucas.meyer@cloudnine.app",
              currency: "USD",
              amountCents: 6000,
              refundedCents: 2500,
              status: "PARTIALLY_REFUNDED",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            refund: {
              id: "ref_recovered",
              transactionId: "txn_rg_04",
              amountCents: 2500,
              idempotencyKey: idemKey,
            },
            transaction: {
              id: "txn_rg_04",
              status: "PARTIALLY_REFUNDED",
              refundedCents: 2500,
            },
            idempotentReplay: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );
    vi.stubGlobal("fetch", fetchMock);

    // 1. Timeout attempt
    const res1 = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({
          transactionId: "txn_rg_04",
          amountCents: 2500,
          customerEmail: "lucas.meyer@cloudnine.app",
        }),
      })
    );
    expect(res1.status).toBe(504);
    const body1 = (await res1.json()) as {
      decision: string;
      actionLogId: string;
    };
    expect(body1.decision).toBe("UPSTREAM_TIMEOUT");

    const timeoutLog = await prisma.actionLog.findUniqueOrThrow({
      where: { id: body1.actionLogId },
    });
    expect(timeoutLog.idempotencyKey).toBeNull();
    expect(timeoutLog.clientIdempotencyKey).toBe(idemKey);
    expect(timeoutLog.httpStatus).toBe(504);

    // 2. Retry with the SAME Idempotency-Key hits upstream again instead of returning cached 504
    const res2 = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({
          transactionId: "txn_rg_04",
          amountCents: 2500,
          customerEmail: "lucas.meyer@cloudnine.app",
        }),
      })
    );
    expect(res2.status).toBe(200);
    expect(res2.headers.get("X-Idempotent-Replay")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // 3. Subsequent replay with SAME key returns cached terminal 200 with X-Idempotent-Replay: true
    const res3 = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({
          transactionId: "txn_rg_04",
          amountCents: 2500,
          customerEmail: "lucas.meyer@cloudnine.app",
        }),
      })
    );
    expect(res3.status).toBe(200);
    expect(res3.headers.get("X-Idempotent-Replay")).toBe("true");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("protects PATCH /api/policy and POST /api/kill-switch with ADMIN_API_SECRET and writes ControlPlaneAudit", async () => {
    const unauthPolicy = await policyPatch(
      new Request("http://localhost:3000/api/policy", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          maxRefundCents: 10000,
          maxActionsPerMinute: 3,
        }),
      })
    );
    expect(unauthPolicy.status).toBe(401);

    const unauthKill = await killSwitchPost(
      new Request("http://localhost:3000/api/kill-switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: "GLOBAL", enabled: true }),
      })
    );
    expect(unauthKill.status).toBe(401);

    const authPolicy = await policyPatch(
      new Request("http://localhost:3000/api/policy", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminSecret()}`,
        },
        body: JSON.stringify({
          maxRefundCents: 12000,
          maxActionsPerMinute: 4,
          maxRollingSpendCents: 25000,
          rollingWindowMinutes: 30,
        }),
      })
    );
    expect(authPolicy.status).toBe(200);
    const policyBody = (await authPolicy.json()) as {
      auditEvent: { id: string; eventType: string };
    };
    expect(policyBody.auditEvent.eventType).toBe("POLICY_UPDATED");
    createdAuditIds.push(policyBody.auditEvent.id);

    const authKill = await killSwitchPost(
      new Request("http://localhost:3000/api/kill-switch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-secret": adminSecret(),
        },
        body: JSON.stringify({ scope: "GLOBAL", enabled: true }),
      })
    );
    expect(authKill.status).toBe(200);
    const killBody = (await authKill.json()) as {
      auditEvent: { id: string; eventType: string };
    };
    expect(killBody.auditEvent.eventType).toBe("KILL_SWITCH_TOGGLED");
    createdAuditIds.push(killBody.auditEvent.id);
  });
});
