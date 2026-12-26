import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  decideApprovalAction,
  replayPolicyAction,
  toggleKillSwitchAction,
  updatePolicyAction,
} from "@/app/actions";
import { POST as adminSessionPost } from "@/app/api/admin/session/route";
import { POST as approvalDecisionPost } from "@/app/api/approvals/[id]/decision/route";
import { GET as approvalsGet } from "@/app/api/approvals/route";
import { POST as killSwitchPost } from "@/app/api/kill-switch/route";
import { GET as logsGet } from "@/app/api/logs/route";
import { POST as policyReplayPost } from "@/app/api/policy/replay/route";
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
        hardBlockRefundCents: 30000,
        maxActionsPerMinute: 5,
        maxRollingSpendCents: 30000,
        rollingWindowMinutes: 60,
        enforcementMode: "ENFORCE",
        globalKillSwitch: false,
        active: true,
      },
      create: {
        name: "default-refund-guard",
        maxRefundCents: 15000,
        hardBlockRefundCents: 30000,
        maxActionsPerMinute: 5,
        maxRollingSpendCents: 30000,
        rollingWindowMinutes: 60,
        enforcementMode: "ENFORCE",
        globalKillSwitch: false,
        active: true,
      },
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    if (createdAgentIds.length > 0) {
      await prisma.approvalRequest.deleteMany({
        where: { agentId: { in: createdAgentIds } },
      });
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
        hardBlockRefundCents: 30000,
        maxActionsPerMinute: 5,
        maxRollingSpendCents: 30000,
        rollingWindowMinutes: 60,
        enforcementMode: "ENFORCE",
        globalKillSwitch: false,
        active: true,
      },
      create: {
        name: "default-refund-guard",
        maxRefundCents: 15000,
        hardBlockRefundCents: 30000,
        maxActionsPerMinute: 5,
        maxRollingSpendCents: 30000,
        rollingWindowMinutes: 60,
        enforcementMode: "ENFORCE",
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

  it("executes shadow-eligible blocks as SHADOW_WOULD_BLOCK in SHADOW mode while still enforcing kill switches, ownership, and burst limits", async () => {
    const agentId = newId("shadow_agent");
    const rawKey = `rg_test_${randomUUID()}`;
    await seedTestAgentKey(agentId, rawKey);

    await prisma.policyRule.update({
      where: { name: "default-refund-guard" },
      data: {
        maxRefundCents: 15000,
        maxActionsPerMinute: 5,
        maxRollingSpendCents: 30000,
        rollingWindowMinutes: 60,
        enforcementMode: "SHADOW",
        globalKillSwitch: false,
      },
    });

    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const targetUrl = String(url);
      if (init?.method === "GET" && targetUrl.includes("/api/mock-stripe/transactions/")) {
        return new Response(
          JSON.stringify({
            transaction: {
              id: "txn_shadow_400",
              customerEmail: "alice@example.com",
              currency: "USD",
              amountCents: 40000,
              refundedCents: 0,
              status: "PAID",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (init?.method === "POST" && targetUrl.endsWith("/api/mock-stripe/refund")) {
        return new Response(
          JSON.stringify({
            refund: {
              id: "ref_shadow_400",
              transactionId: "txn_shadow_400",
              amountCents: 40000,
              idempotencyKey: "shadow_overcap_1",
            },
            transaction: {
              id: "txn_shadow_400",
              status: "REFUNDED",
              refundedCents: 40000,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      throw new Error(`Unexpected fetch URL in test: ${targetUrl}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    // 1. Over-cap $400 refund executes upstream in SHADOW mode, hides signal from agent
    const shadowRes = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
          "Idempotency-Key": "shadow_overcap_1",
        },
        body: JSON.stringify({
          transactionId: "txn_shadow_400",
          amountCents: 40000,
          customerEmail: "alice@example.com",
          currency: "USD",
        }),
      })
    );
    expect(shadowRes.status).toBe(200);
    expect(shadowRes.headers.get("x-rewindguard-mode")).toBeNull();
    const shadowBody = (await shadowRes.json()) as {
      allowed: boolean;
      decision: string;
      reason: string;
      actionLogId: string;
    };
    expect(shadowBody.allowed).toBe(true);
    expect(shadowBody.decision).toBe("ALLOWED");
    expect(shadowBody.reason).toBe("Approved by RewindGuard execution policy.");
    expect(shadowBody.reason).not.toMatch(/\d/);

    const savedShadowLog = await prisma.actionLog.findUnique({
      where: { id: shadowBody.actionLogId },
    });
    expect(savedShadowLog?.decision).toBe("SHADOW_WOULD_BLOCK");
    expect(savedShadowLog?.enforcementMode).toBe("SHADOW");
    expect(savedShadowLog?.shadowWouldBlockDecision).toBe("BLOCKED_POLICY");
    expect(savedShadowLog?.httpStatus).toBe(200);
    expect(savedShadowLog?.upstreamStatus).toBe(200);

    // 2. Idempotent replay hides shadow signal unless REWINDGUARD_DEBUG_HEADERS=true
    const callsBeforeReplay = fetchMock.mock.calls.length;
    const replayRes = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
          "Idempotency-Key": "shadow_overcap_1",
        },
        body: JSON.stringify({
          transactionId: "txn_shadow_400",
          amountCents: 40000,
          customerEmail: "alice@example.com",
          currency: "USD",
        }),
      })
    );
    expect(replayRes.status).toBe(200);
    expect(replayRes.headers.get("x-idempotent-replay")).toBe("true");
    expect(replayRes.headers.get("x-rewindguard-mode")).toBeNull();
    const replayBody = (await replayRes.json()) as { decision: string };
    expect(replayBody.decision).toBe("ALLOWED");
    expect(fetchMock.mock.calls.length).toBe(callsBeforeReplay);

    // 3. Wrong customerEmail STILL hard-blocks with 403 BLOCKED_OWNERSHIP in SHADOW mode
    const ownerRes = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
        },
        body: JSON.stringify({
          transactionId: "txn_shadow_400",
          amountCents: 40000,
          customerEmail: "attacker@evil.example",
          currency: "USD",
        }),
      })
    );
    expect(ownerRes.status).toBe(403);
    const ownerBody = (await ownerRes.json()) as { decision: string };
    expect(ownerBody.decision).toBe("BLOCKED_OWNERSHIP");

    // 4. Rolling spend counts SHADOW_WOULD_BLOCK money when switched back to ENFORCE
    await prisma.policyRule.update({
      where: { name: "default-refund-guard" },
      data: { enforcementMode: "ENFORCE" },
    });
    const budgetCheckRes = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
        },
        body: JSON.stringify({
          transactionId: "txn_shadow_400",
          amountCents: 4500,
          customerEmail: "alice@example.com",
          currency: "USD",
        }),
      })
    );
    expect(budgetCheckRes.status).toBe(403);
    const budgetCheckBody = (await budgetCheckRes.json()) as { decision: string };
    expect(budgetCheckBody.decision).toBe("BLOCKED_BUDGET");

    // 5. Global kill switch STILL hard-blocks in SHADOW mode
    await prisma.policyRule.update({
      where: { name: "default-refund-guard" },
      data: { enforcementMode: "SHADOW", globalKillSwitch: true },
    });
    const killRes = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
        },
        body: JSON.stringify({
          transactionId: "txn_shadow_400",
          amountCents: 4500,
          customerEmail: "alice@example.com",
          currency: "USD",
        }),
      })
    );
    expect(killRes.status).toBe(403);
    const killResBody = (await killRes.json()) as { decision: string };
    expect(killResBody.decision).toBe("BLOCKED_KILL_SWITCH");

    // 6. Anti-enumeration burst limit STILL hard-blocks with 429 in SHADOW mode
    await prisma.policyRule.update({
      where: { name: "default-refund-guard" },
      data: { enforcementMode: "SHADOW", globalKillSwitch: false },
    });
    for (let i = 0; i < 15; i += 1) {
      await prisma.actionLog.create({
        data: {
          agentId,
          endpoint: "/api/proxy/refund",
          payloadJson: "{}",
          amountCents: 4500,
          decision: "TARGET_REJECTED",
          reason: "Seeded probe",
          httpStatus: 404,
        },
      });
    }
    const burstRes = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
        },
        body: JSON.stringify({
          transactionId: "txn_shadow_400",
          amountCents: 4500,
          customerEmail: "alice@example.com",
          currency: "USD",
        }),
      })
    );
    expect(burstRes.status).toBe(429);
    const burstBody = (await burstRes.json()) as { decision: string };
    expect(burstBody.decision).toBe("BLOCKED_LOOP");
  });

  it("records actual upstreamStatus (200) on 502 malformed upstream payloads, guards malformed cookies, and serves POST /api/policy/replay", async () => {
    const agentId = newId("replay_agent");
    const rawKey = `rg_test_${randomUUID()}`;
    await seedTestAgentKey(agentId, rawKey);

    // 1. Upstream HTTP 200 with invalid JSON -> httpStatus 502, upstreamStatus 200
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(JSON.stringify({ invalid: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      })
    );

    const badPayloadRes = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
        },
        body: JSON.stringify({
          transactionId: "txn_bad_json",
          amountCents: 4500,
          customerEmail: "alice@example.com",
          currency: "USD",
        }),
      })
    );
    expect(badPayloadRes.status).toBe(502);
    const badBody = (await badPayloadRes.json()) as { actionLogId: string };
    const badLog = await prisma.actionLog.findUnique({
      where: { id: badBody.actionLogId },
    });
    expect(badLog?.httpStatus).toBe(502);
    expect(badLog?.upstreamStatus).toBe(200);

    // 2. Malformed Cookie percent-encoding returns 401 cleanly (no URIError 500)
    const malformedCookieRes = await policyGet(
      new Request("http://localhost:3000/api/policy", {
        headers: { Cookie: `${ADMIN_SESSION_COOKIE}=%E0%A4%A` },
      })
    );
    expect(malformedCookieRes.status).toBe(401);

    // 3. Non-production devQuickUnlock sets signed session cookie without sending secret
    const devUnlockRes = await adminSessionPost(
      new Request("http://localhost:3000/api/admin/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ devQuickUnlock: true }),
      })
    );
    expect(devUnlockRes.status).toBe(200);
    expect(devUnlockRes.headers.get("set-cookie")).toContain(
      `${ADMIN_SESSION_COOKIE}=`
    );

    // 4. replayPolicyAction and POST /api/policy/replay enforce auth and return diff report
    const unauthAction = await replayPolicyAction({
      maxRefundCents: 10000,
      maxActionsPerMinute: 5,
      maxRollingSpendCents: 30000,
      rollingWindowMinutes: 60,
    });
    expect(unauthAction).toEqual({ ok: false, error: "Unauthorized" });

    const unauthReplayApi = await policyReplayPost(
      new Request("http://localhost:3000/api/policy/replay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          maxRefundCents: 10000,
          maxActionsPerMinute: 5,
          maxRollingSpendCents: 30000,
          rollingWindowMinutes: 60,
        }),
      })
    );
    expect(unauthReplayApi.status).toBe(401);

    const t0 = new Date();
    await prisma.actionLog.createMany({
      data: [
        {
          agentId,
          endpoint: "/api/proxy/refund",
          payloadJson: "{}",
          amountCents: 4500,
          decision: "ALLOWED",
          reason: "Seeded allowed $45",
          httpStatus: 200,
          createdAt: new Date(t0.getTime() - 120_000),
        },
        {
          agentId,
          endpoint: "/api/proxy/refund",
          payloadJson: "{}",
          amountCents: 14000,
          decision: "SHADOW_WOULD_BLOCK",
          shadowWouldBlockDecision: "BLOCKED_POLICY",
          enforcementMode: "SHADOW",
          reason: "Seeded shadow $140",
          httpStatus: 200,
          createdAt: new Date(t0.getTime() - 60_000),
        },
      ],
    });

    const authReplayRes = await policyReplayPost(
      new Request("http://localhost:3000/api/policy/replay", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminSecret()}`,
        },
        body: JSON.stringify({
          maxRefundCents: 10000,
          maxActionsPerMinute: 5,
          maxRollingSpendCents: 30000,
          rollingWindowMinutes: 60,
          lookbackHours: 24,
          agentId,
        }),
      })
    );
    expect(authReplayRes.status).toBe(200);
    const replayBody = (await authReplayRes.json()) as {
      policyEvaluatedCount: number;
      skippedNonPolicyCount: number;
      newlyBlockedCount: number;
      wouldBlockSpendSavedCents: number;
    };
    expect(replayBody.policyEvaluatedCount).toBe(2);
    expect(replayBody.skippedNonPolicyCount).toBe(1); // the 502 UPSTREAM_ERROR log above
    expect(replayBody.newlyBlockedCount).toBe(1);
    expect(replayBody.wouldBlockSpendSavedCents).toBe(14000);
  });

  it("escalates $225 refund to 202 PENDING_APPROVAL after ownership check, enforces single-flight approval, and supports reject/expiry", async () => {
    const agentId = newId("approval_agent");
    const rawKey = `rg_test_${randomUUID()}`;
    await seedTestAgentKey(agentId, rawKey);

    let postRefundCalls = 0;
    const fetchMock = vi.fn(
      async (url: string | URL | Request, init?: RequestInit) => {
        const targetUrl = String(url);
        if (
          init?.method === "GET" &&
          targetUrl.includes("/api/mock-stripe/transactions/")
        ) {
          return new Response(
            JSON.stringify({
              transaction: {
                id: "txn_apr_225",
                customerEmail: "devon.brooks@summit.io",
                currency: "USD",
                amountCents: 22500,
                refundedCents: 0,
                status: "PAID",
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }

        if (
          init?.method === "POST" &&
          targetUrl.endsWith("/api/mock-stripe/refund")
        ) {
          postRefundCalls += 1;
          return new Response(
            JSON.stringify({
              refund: {
                id: `ref_apr_${postRefundCalls}`,
                transactionId: "txn_apr_225",
                amountCents: 22500,
                idempotencyKey: "approval_exec_key",
              },
              transaction: {
                id: "txn_apr_225",
                status: "REFUNDED",
                refundedCents: 22500,
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }

        throw new Error(`Unexpected fetch URL: ${targetUrl}`);
      }
    );
    vi.stubGlobal("fetch", fetchMock);

    // 1. Mismatched customerEmail on $225 refund -> 403 BLOCKED_OWNERSHIP and ZERO ApprovalRequest rows
    const badOwnerRes = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
        },
        body: JSON.stringify({
          transactionId: "txn_apr_225",
          amountCents: 22500,
          customerEmail: "wrong@attacker.io",
          currency: "USD",
        }),
      })
    );
    expect(badOwnerRes.status).toBe(403);
    expect(postRefundCalls).toBe(0);
    const badOwnerCount = await prisma.approvalRequest.count({
      where: { agentId },
    });
    expect(badOwnerCount).toBe(0);

    // 2. Valid ownership on $225 refund -> 202 PENDING_APPROVAL + X-RewindGuard-Do-Not-Retry: true
    const escalatedRes = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
          "Idempotency-Key": "esc_key_225",
        },
        body: JSON.stringify({
          transactionId: "txn_apr_225",
          amountCents: 22500,
          customerEmail: "devon.brooks@summit.io",
          currency: "USD",
        }),
      })
    );
    expect(escalatedRes.status).toBe(202);
    expect(escalatedRes.headers.get("x-rewindguard-do-not-retry")).toBe("true");
    const escalatedBody = (await escalatedRes.json()) as {
      allowed: boolean;
      decision: string;
      status: string;
      approvalId: string;
      actionLogId: string;
      do_not_retry: boolean;
      retry_allowed: boolean;
    };
    expect(escalatedBody.allowed).toBe(false);
    expect(escalatedBody.decision).toBe("PENDING_APPROVAL");
    expect(escalatedBody.status).toBe("PENDING_APPROVAL");
    expect(escalatedBody.do_not_retry).toBe(true);
    expect(escalatedBody.retry_allowed).toBe(false);
    expect(postRefundCalls).toBe(0);

    // 3. Idempotent retry returns the exact same approvalId without duplicating tickets
    const retryRes = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
          "Idempotency-Key": "esc_key_225",
        },
        body: JSON.stringify({
          transactionId: "txn_apr_225",
          amountCents: 22500,
          customerEmail: "devon.brooks@summit.io",
          currency: "USD",
        }),
      })
    );
    expect(retryRes.status).toBe(202);
    expect(retryRes.headers.get("x-idempotent-replay")).toBe("true");
    expect(retryRes.headers.get("x-rewindguard-do-not-retry")).toBe("true");
    const retryBody = (await retryRes.json()) as { approvalId: string };
    expect(retryBody.approvalId).toBe(escalatedBody.approvalId);

    // 4. Auth boundary checks on approvals routes & server action
    expect(
      (await approvalsGet(new Request("http://localhost:3000/api/approvals")))
        .status
    ).toBe(401);
    expect(
      (
        await approvalDecisionPost(
          new Request(
            `http://localhost:3000/api/approvals/${escalatedBody.approvalId}/decision`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "APPROVE" }),
            }
          ),
          { params: Promise.resolve({ id: escalatedBody.approvalId }) }
        )
      ).status
    ).toBe(401);
    expect(
      await decideApprovalAction({
        approvalId: escalatedBody.approvalId,
        action: "APPROVE",
      })
    ).toEqual({ ok: false, error: "Unauthorized" });

    // 5. Approve & Execute runs upstream once, logs APPROVED_EXECUTED, and rejects double-approve (409)
    const approveRes = await approvalDecisionPost(
      new Request(
        `http://localhost:3000/api/approvals/${escalatedBody.approvalId}/decision`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${adminSecret()}`,
          },
          body: JSON.stringify({
            action: "APPROVE",
            reviewNote: "Verified customer invoice",
          }),
        }
      ),
      { params: Promise.resolve({ id: escalatedBody.approvalId }) }
    );
    expect(approveRes.status).toBe(200);
    expect(postRefundCalls).toBe(1);
    const approveBody = (await approveRes.json()) as {
      approval: { id: string; status: string; executionActionLogId: string };
      executionLog: { id: string; decision: string };
      auditEvent: { id: string };
    };
    createdAuditIds.push(approveBody.auditEvent.id);
    expect(approveBody.approval.status).toBe("APPROVED");
    expect(approveBody.executionLog.decision).toBe("APPROVED_EXECUTED");

    const doubleApproveRes = await approvalDecisionPost(
      new Request(
        `http://localhost:3000/api/approvals/${escalatedBody.approvalId}/decision`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${adminSecret()}`,
          },
          body: JSON.stringify({ action: "APPROVE" }),
        }
      ),
      { params: Promise.resolve({ id: escalatedBody.approvalId }) }
    );
    expect(doubleApproveRes.status).toBe(409);
    expect(postRefundCalls).toBe(1);

    // 6. Approved $225 counts toward $300 rolling spend budget
    const secondEscRes = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
          "Idempotency-Key": "esc_key_225_reject",
        },
        body: JSON.stringify({
          transactionId: "txn_apr_225",
          amountCents: 22500,
          customerEmail: "devon.brooks@summit.io",
          currency: "USD",
        }),
      })
    );
    expect(secondEscRes.status).toBe(403);

    await prisma.policyRule.update({
      where: { name: "default-refund-guard" },
      data: { maxRollingSpendCents: 100000 },
    });

    const rejectEscRes = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
          "Idempotency-Key": "esc_key_225_reject_2",
        },
        body: JSON.stringify({
          transactionId: "txn_apr_225",
          amountCents: 22500,
          customerEmail: "devon.brooks@summit.io",
          currency: "USD",
        }),
      })
    );
    expect(rejectEscRes.status).toBe(202);
    const rejectEscBody = (await rejectEscRes.json()) as { approvalId: string };

    const rejectDecisionRes = await approvalDecisionPost(
      new Request(
        `http://localhost:3000/api/approvals/${rejectEscBody.approvalId}/decision`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${adminSecret()}`,
          },
          body: JSON.stringify({ action: "REJECT", reviewNote: "Declined" }),
        }
      ),
      { params: Promise.resolve({ id: rejectEscBody.approvalId }) }
    );
    expect(rejectDecisionRes.status).toBe(200);
    const rejectBody = (await rejectDecisionRes.json()) as {
      approval: { status: string };
      auditEvent: { id: string };
    };
    createdAuditIds.push(rejectBody.auditEvent.id);
    expect(rejectBody.approval.status).toBe("REJECTED");
    expect(postRefundCalls).toBe(1);

    // 7. Expired approval cannot be approved (409 + marked EXPIRED)
    const expEscRes = await proxyRefundPost(
      new Request("http://localhost:3000/api/proxy/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
          "Idempotency-Key": "esc_key_225_expired",
        },
        body: JSON.stringify({
          transactionId: "txn_apr_225",
          amountCents: 22500,
          customerEmail: "devon.brooks@summit.io",
          currency: "USD",
        }),
      })
    );
    expect(expEscRes.status).toBe(202);
    const expEscBody = (await expEscRes.json()) as { approvalId: string };
    await prisma.approvalRequest.update({
      where: { id: expEscBody.approvalId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const expDecisionRes = await approvalDecisionPost(
      new Request(
        `http://localhost:3000/api/approvals/${expEscBody.approvalId}/decision`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${adminSecret()}`,
          },
          body: JSON.stringify({ action: "APPROVE" }),
        }
      ),
      { params: Promise.resolve({ id: expEscBody.approvalId }) }
    );
    expect(expDecisionRes.status).toBe(409);
    const expiredRow = await prisma.approvalRequest.findUnique({
      where: { id: expEscBody.approvalId },
    });
    expect(expiredRow?.status).toBe("EXPIRED");
  });
});
