import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toggleKillSwitchAction, updatePolicyAction } from "@/app/actions";
import { POST as adminSessionPost } from "@/app/api/admin/session/route";
import { POST as killSwitchPost } from "@/app/api/kill-switch/route";
import { GET as logsGet } from "@/app/api/logs/route";
import { GET as policyGet, PATCH as policyPatch } from "@/app/api/policy/route";
import { POST as proxyRefundPost } from "@/app/api/proxy/refund/route";
import { GET as transactionsGet } from "@/app/api/transactions/route";
import {
  ADMIN_SESSION_COOKIE,
  createAdminSessionToken,
  getExpectedAdminSecret,
} from "@/lib/auth/admin";
import { hashAgentKey } from "@/lib/auth/agent";
import { prisma } from "@/lib/db";

describe("Phase B Proxy, Session Auth & Gap Closure", () => {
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

  it("blocks mismatched customerEmail with 403 BLOCKED_OWNERSHIP and trips 429 anti-enumeration burst cap", async () => {
    const agentId = newId("idor_burst");
    const rawKey = newId("raw_key");
    await seedTestAgentKey(agentId, rawKey);

    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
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
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    for (let i = 0; i < 15; i++) {
      const probeRes = await proxyRefundPost(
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
      expect(probeRes.status).toBe(403);
      const probeBody = (await probeRes.json()) as {
        decision: string;
        reason: string;
      };
      expect(probeBody.decision).toBe("BLOCKED_OWNERSHIP");
      expect(probeBody.reason).not.toContain("priya.patel@brightlabs.dev");
    }

    expect(fetchMock).toHaveBeenCalledTimes(15);

    // 16th probe must trip 429 BLOCKED_LOOP before hitting upstream again
    const burstBlocked = await proxyRefundPost(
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
    expect(burstBlocked.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(15);

    const burstBody = (await burstBlocked.json()) as {
      decision: string;
      reason: string;
      actionLogId: string;
    };
    expect(burstBody.decision).toBe("BLOCKED_LOOP");
    expect(burstBody.reason).not.toMatch(/\d/);

    const burstLog = await prisma.actionLog.findUniqueOrThrow({
      where: { id: burstBody.actionLogId },
    });
    expect(burstLog.httpStatus).toBe(429);
    expect(burstLog.upstreamStatus).toBeNull();
  });

  it("logs UPSTREAM_TIMEOUT with httpStatus 504 and upstreamStatus null, allowing retry with same Idempotency-Key", async () => {
    const agentId = newId("retry_agent");
    const rawKey = newId("raw_key");
    const idemKey = newId("idem");
    await seedTestAgentKey(agentId, rawKey);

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
      .mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"))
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
    expect(timeoutLog.upstreamStatus).toBeNull();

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

  it("protects GET /api/policy, GET /api/logs, GET /api/transactions, and Server Actions behind admin auth/session", async () => {
    const [unauthPolicy, unauthLogs, unauthTxns] = await Promise.all([
      policyGet(new Request("http://localhost:3000/api/policy")),
      logsGet(new Request("http://localhost:3000/api/logs")),
      transactionsGet(new Request("http://localhost:3000/api/transactions")),
    ]);
    expect(unauthPolicy.status).toBe(401);
    expect(unauthLogs.status).toBe(401);
    expect(unauthTxns.status).toBe(401);

    // Server Actions must reject unauthenticated invocations
    const actionRes1 = await updatePolicyAction({
      maxRefundCents: 10000,
      maxActionsPerMinute: 3,
    });
    expect(actionRes1).toEqual({ ok: false, error: "Unauthorized" });

    const actionRes2 = await toggleKillSwitchAction({
      scope: "GLOBAL",
      enabled: true,
    });
    expect(actionRes2).toEqual({ ok: false, error: "Unauthorized" });

    // Bearer ADMIN_API_SECRET succeeds on read APIs
    const [bearerPolicy, bearerLogs, bearerTxns] = await Promise.all([
      policyGet(
        new Request("http://localhost:3000/api/policy", {
          headers: { Authorization: `Bearer ${adminSecret()}` },
        })
      ),
      logsGet(
        new Request("http://localhost:3000/api/logs", {
          headers: { Authorization: `Bearer ${adminSecret()}` },
        })
      ),
      transactionsGet(
        new Request("http://localhost:3000/api/transactions", {
          headers: { Authorization: `Bearer ${adminSecret()}` },
        })
      ),
    ]);
    expect(bearerPolicy.status).toBe(200);
    expect(bearerLogs.status).toBe(200);
    expect(bearerTxns.status).toBe(200);

    // Signed session cookie issued via POST /api/admin/session succeeds on read APIs
    const sessionLoginRes = await adminSessionPost(
      new Request("http://localhost:3000/api/admin/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret: adminSecret() }),
      })
    );
    expect(sessionLoginRes.status).toBe(200);
    const setCookieHeader = sessionLoginRes.headers.get("set-cookie");
    expect(setCookieHeader).toContain(`${ADMIN_SESSION_COOKIE}=`);

    const signedCookie = createAdminSessionToken(adminSecret());
    const [cookiePolicy, cookieLogs, cookieTxns] = await Promise.all([
      policyGet(
        new Request("http://localhost:3000/api/policy", {
          headers: { Cookie: `${ADMIN_SESSION_COOKIE}=${signedCookie}` },
        })
      ),
      logsGet(
        new Request("http://localhost:3000/api/logs", {
          headers: { Cookie: `${ADMIN_SESSION_COOKIE}=${signedCookie}` },
        })
      ),
      transactionsGet(
        new Request("http://localhost:3000/api/transactions", {
          headers: { Cookie: `${ADMIN_SESSION_COOKIE}=${signedCookie}` },
        })
      ),
    ]);
    expect(cookiePolicy.status).toBe(200);
    expect(cookieLogs.status).toBe(200);
    expect(cookieTxns.status).toBe(200);

    // Mutating admin REST routes still enforce header auth
    const unauthPatch = await policyPatch(
      new Request("http://localhost:3000/api/policy", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          maxRefundCents: 10000,
          maxActionsPerMinute: 3,
        }),
      })
    );
    expect(unauthPatch.status).toBe(401);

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
    createdAuditIds.push(killBody.auditEvent.id);
  });
});
