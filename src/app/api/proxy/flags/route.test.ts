import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as flagsGet } from "@/app/api/flags/route";
import {
  GET as mockFlagKeyGet,
  PUT as mockFlagKeyPut,
} from "@/app/api/mock-flags/[key]/route";
import { GET as mockFlagsListGet } from "@/app/api/mock-flags/route";
import { POST as proxyFlagPost } from "@/app/api/proxy/flags/[key]/route";
import { POST as rollbackSinglePost } from "@/app/api/rollback/[actionLogId]/route";
import { POST as rollbackBatchPost } from "@/app/api/rollback/batch/route";
import { getExpectedAdminSecret } from "@/lib/auth/admin";
import { hashAgentKey } from "@/lib/auth/agent";
import { prisma } from "@/lib/db";

describe("Phase C3 Feature Flag Connector & HTTP Rollback", () => {
  const createdAgentIds: string[] = [];
  const createdAuditIds: string[] = [];
  const testFlagKey = "test_c3_reversible_flag";

  function newId(prefix: string) {
    return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  }

  function adminSecret() {
    return getExpectedAdminSecret() ?? "rg_admin_dev_secret";
  }

  async function seedAgent(agentId: string, rawKey: string) {
    createdAgentIds.push(agentId);
    await prisma.agentKey.create({
      data: {
        agentId,
        name: `Flag Test ${agentId}`,
        keyHash: hashAgentKey(rawKey),
        active: true,
        killed: false,
      },
    });
  }

  function stubFlagsHttpFetch() {
    const fetchMock = vi.fn(
      async (url: string | URL | Request, init?: RequestInit) => {
        const parsedUrl = new URL(String(url));
        const segments = parsedUrl.pathname.split("/").filter(Boolean);
        const key = decodeURIComponent(segments[segments.length - 1] ?? "");
        const req = new Request(parsedUrl.toString(), {
          method: init?.method ?? "GET",
          headers: init?.headers,
          body: init?.body,
        });
        if (req.method === "GET") {
          return mockFlagKeyGet(req, {
            params: Promise.resolve({ key }),
          });
        }
        if (req.method === "PUT") {
          return mockFlagKeyPut(req, {
            params: Promise.resolve({ key }),
          });
        }
        throw new Error(`Unexpected mock-flags HTTP method ${req.method}`);
      }
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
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

    await prisma.mockFeatureFlag.upsert({
      where: { key: testFlagKey },
      update: {
        enabled: false,
        rolloutPercent: 0,
        description: "Test feature flag for C3 rollback verification",
      },
      create: {
        key: testFlagKey,
        enabled: false,
        rolloutPercent: 0,
        description: "Test feature flag for C3 rollback verification",
      },
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await prisma.mockFeatureFlag.deleteMany({ where: { key: testFlagKey } });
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
    await prisma.policyRule.update({
      where: { name: "default-refund-guard" },
      data: { globalKillSwitch: false, active: true },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("enforces Bearer auth on target mock-flags, dashboard /api/flags, and proxy flag endpoints", async () => {
    const unauthMockList = await mockFlagsListGet(
      new Request("http://localhost:3000/api/mock-flags")
    );
    expect(unauthMockList.status).toBe(401);

    const unauthMockPut = await mockFlagKeyPut(
      new Request(`http://localhost:3000/api/mock-flags/${testFlagKey}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true, rolloutPercent: 50 }),
      }),
      { params: Promise.resolve({ key: testFlagKey }) }
    );
    expect(unauthMockPut.status).toBe(401);

    const unauthDashFlags = await flagsGet(
      new Request("http://localhost:3000/api/flags")
    );
    expect(unauthDashFlags.status).toBe(401);

    const authDashFlags = await flagsGet(
      new Request("http://localhost:3000/api/flags", {
        headers: { Authorization: `Bearer ${adminSecret()}` },
      })
    );
    expect(authDashFlags.status).toBe(200);

    const unauthProxy = await proxyFlagPost(
      new Request(`http://localhost:3000/api/proxy/flags/${testFlagKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true, rolloutPercent: 50 }),
      }),
      { params: Promise.resolve({ key: testFlagKey }) }
    );
    expect(unauthProxy.status).toBe(401);
  });

  it("persists REVERSIBLE snapshots via HTTP ConnectorAdapter, restores via HTTP compensation, and rejects drift with 409", async () => {
    const agentId = newId("flag_agent");
    const rawKey = newId("flag_key");
    await seedAgent(agentId, rawKey);

    const fetchMock = stubFlagsHttpFetch();

    // 1. Mutate flag cleanly from disabled/0% -> enabled/50%
    const res1 = await proxyFlagPost(
      new Request(`http://localhost:3000/api/proxy/flags/${testFlagKey}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
          "Idempotency-Key": "flag_mut_1",
        },
        body: JSON.stringify({ enabled: true, rolloutPercent: 50 }),
      }),
      { params: Promise.resolve({ key: testFlagKey }) }
    );
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      allowed: boolean;
      reversibility: string;
      actionLogId: string;
      flag: { enabled: boolean; rolloutPercent: number };
    };
    expect(body1.allowed).toBe(true);
    expect(body1.reversibility).toBe("REVERSIBLE");
    expect(body1.flag.enabled).toBe(true);
    expect(body1.flag.rolloutPercent).toBe(50);
    expect(fetchMock).toHaveBeenCalledTimes(2); // GET before + PUT execute

    const snapLog1 = await prisma.actionLog.findUnique({
      where: { id: body1.actionLogId },
      include: { snapshots: true },
    });
    expect(snapLog1?.reversibility).toBe("REVERSIBLE");
    expect(snapLog1?.snapshots).toHaveLength(1);
    expect(snapLog1?.snapshots[0]?.targetTable).toBe("MockFeatureFlag");
    expect(snapLog1?.snapshots[0]?.afterStateJson).toContain('"rolloutPercent":50');

    // 2. Apply a second mutation (50% -> 100%) to test drift rejection & LIFO batch rollback
    const res2 = await proxyFlagPost(
      new Request(`http://localhost:3000/api/proxy/flags/${testFlagKey}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
          "Idempotency-Key": "flag_mut_2",
        },
        body: JSON.stringify({ enabled: true, rolloutPercent: 100 }),
      }),
      { params: Promise.resolve({ key: testFlagKey }) }
    );
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { actionLogId: string };

    // 3. Attempting out-of-order single rollback on action #1 must fail with 409 drift
    const driftRollback = await rollbackSinglePost(
      new Request(
        `http://localhost:3000/api/rollback/${body1.actionLogId}`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${adminSecret()}` },
        }
      ),
      { params: Promise.resolve({ actionLogId: body1.actionLogId }) }
    );
    expect(driftRollback.status).toBe(409);

    // Flag state remains untouched at 100%
    const currentFlagAfterDrift = await prisma.mockFeatureFlag.findUnique({
      where: { key: testFlagKey },
    });
    expect(currentFlagAfterDrift?.rolloutPercent).toBe(100);

    // 4. Rolling back #2 then #1 via batch rollback restores disabled/0% cleanly
    const batchRes = await rollbackBatchPost(
      new Request("http://localhost:3000/api/rollback/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminSecret()}`,
        },
        body: JSON.stringify({ agentId }),
      })
    );
    expect(batchRes.status).toBe(200);
    const batchBody = (await batchRes.json()) as {
      rolledBackCount: number;
      actionLogIds: string[];
      failed: unknown[];
    };
    expect(batchBody.rolledBackCount).toBe(2);
    expect(batchBody.actionLogIds).toEqual([
      body2.actionLogId,
      body1.actionLogId,
    ]);
    expect(batchBody.failed).toHaveLength(0);

    const restoredFlag = await prisma.mockFeatureFlag.findUnique({
      where: { key: testFlagKey },
    });
    expect(restoredFlag?.enabled).toBe(false);
    expect(restoredFlag?.rolloutPercent).toBe(0);

    const audits = await prisma.controlPlaneAudit.findMany({
      where: { eventType: "ROLLBACK_EXECUTED" },
      orderBy: { createdAt: "desc" },
      take: 1,
    });
    if (audits[0]) createdAuditIds.push(audits[0].id);
  });

  it("leaves afterStateJson null and refuses rollback when upstream PUT fails", async () => {
    const agentId = newId("flag_fail");
    const rawKey = newId("flag_fail_key");
    await seedAgent(agentId, rawKey);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const parsedUrl = new URL(String(url));
        const segments = parsedUrl.pathname.split("/").filter(Boolean);
        const key = decodeURIComponent(segments[segments.length - 1] ?? "");
        if ((init?.method ?? "GET") === "GET") {
          return mockFlagKeyGet(
            new Request(parsedUrl.toString(), {
              method: "GET",
              headers: init?.headers,
            }),
            { params: Promise.resolve({ key }) }
          );
        }
        return new Response(
          JSON.stringify({ error: "Simulated upstream flag failure" }),
          { status: 500, headers: { "Content-Type": "application/json" } }
        );
      })
    );

    const failRes = await proxyFlagPost(
      new Request(`http://localhost:3000/api/proxy/flags/${testFlagKey}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawKey}`,
        },
        body: JSON.stringify({ enabled: true, rolloutPercent: 75 }),
      }),
      { params: Promise.resolve({ key: testFlagKey }) }
    );
    expect(failRes.status).toBe(502);
    const failBody = (await failRes.json()) as {
      decision: string;
      actionLogId: string;
    };
    expect(failBody.decision).toBe("UPSTREAM_ERROR");

    const stored = await prisma.actionLog.findUnique({
      where: { id: failBody.actionLogId },
      include: { snapshots: true },
    });
    expect(stored?.snapshots[0]?.afterStateJson).toBeNull();

    const rollbackAttempt = await rollbackSinglePost(
      new Request(
        `http://localhost:3000/api/rollback/${failBody.actionLogId}`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${adminSecret()}` },
        }
      ),
      { params: Promise.resolve({ actionLogId: failBody.actionLogId }) }
    );
    expect(rollbackAttempt.status).toBe(400);
  });
});
