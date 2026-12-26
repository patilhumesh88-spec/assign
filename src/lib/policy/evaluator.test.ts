import { describe, expect, it } from "vitest";
import { evaluateRefundPolicy, RATE_LIMIT_WINDOW_MS } from "./evaluator";
import type { PolicyRuleData } from "./schemas";

const BASE_RULE: PolicyRuleData = {
  id: "rule_default",
  name: "default-refund-guard",
  maxRefundCents: 15000,
  maxActionsPerMinute: 5,
  maxRollingSpendCents: 30000,
  rollingWindowMinutes: 60,
  globalKillSwitch: false,
  active: true,
};

describe("evaluateRefundPolicy", () => {
  const now = new Date("2026-12-25T12:00:00.000Z");

  it("allows an under-limit refund within rate limit and rolling budget", () => {
    const result = evaluateRefundPolicy({
      agentId: "support-agent-01",
      amountCents: 4500,
      rule: BASE_RULE,
      recentActionTimestamps: [
        new Date(now.getTime() - 10_000),
        new Date(now.getTime() - 25_000),
      ],
      recentAllowedSpendCents: 10000,
      now,
    });

    expect(result.allowed).toBe(true);
    expect(result.decision).toBe("ALLOWED");
    expect(result.recentActionsInWindow).toBe(2);
    expect(result.projectedRollingSpendCents).toBe(14500);
  });

  it("allows a refund exactly equal to maxRefundCents and maxRollingSpendCents", () => {
    const result = evaluateRefundPolicy({
      agentId: "support-agent-01",
      amountCents: 15000,
      rule: BASE_RULE,
      recentActionTimestamps: [],
      recentAllowedSpendCents: 15000,
      now,
    });

    expect(result.allowed).toBe(true);
    expect(result.decision).toBe("ALLOWED");
    expect(result.projectedRollingSpendCents).toBe(30000);
  });

  it("blocks an over-limit refund with BLOCKED_POLICY and redacts numeric thresholds from publicReason", () => {
    const result = evaluateRefundPolicy({
      agentId: "rogue-agent-01",
      amountCents: 40000,
      rule: BASE_RULE,
      recentActionTimestamps: [],
      recentAllowedSpendCents: 0,
      now,
    });

    expect(result.allowed).toBe(false);
    expect(result.decision).toBe("BLOCKED_POLICY");
    expect(result.internalReason).toContain("$400.00");
    expect(result.internalReason).toContain("$150.00");
    expect(result.publicReason).not.toMatch(/\d/);
  });

  it("blocks when rolling cumulative spend exceeds maxRollingSpendCents (BLOCKED_BUDGET) and redacts publicReason", () => {
    const result = evaluateRefundPolicy({
      agentId: "rogue-agent-01",
      amountCents: 12000,
      rule: BASE_RULE,
      recentActionTimestamps: [
        new Date(now.getTime() - 20_000),
        new Date(now.getTime() - 10_000),
      ],
      recentAllowedSpendCents: 24000,
      now,
    });

    expect(result.allowed).toBe(false);
    expect(result.decision).toBe("BLOCKED_BUDGET");
    expect(result.projectedRollingSpendCents).toBe(36000);
    expect(result.internalReason).toContain("$360.00");
    expect(result.internalReason).toContain("$300.00");
    expect(result.publicReason).not.toMatch(/\d/);
  });

  it("allows the 5th action in a 60s window and blocks the 6th with BLOCKED_LOOP and redacted publicReason", () => {
    const fourRecent = Array.from(
      { length: 4 },
      (_, idx) => new Date(now.getTime() - (idx + 1) * 1000)
    );
    const fifthResult = evaluateRefundPolicy({
      agentId: "rogue-loop-01",
      amountCents: 2500,
      rule: BASE_RULE,
      recentActionTimestamps: fourRecent,
      recentAllowedSpendCents: 10000,
      now,
    });
    expect(fifthResult.allowed).toBe(true);
    expect(fifthResult.decision).toBe("ALLOWED");
    expect(fifthResult.recentActionsInWindow).toBe(4);

    const fiveRecent = [...fourRecent, new Date(now.getTime() - 500)];
    const sixthResult = evaluateRefundPolicy({
      agentId: "rogue-loop-01",
      amountCents: 2500,
      rule: BASE_RULE,
      recentActionTimestamps: fiveRecent,
      recentAllowedSpendCents: 12500,
      now,
    });
    expect(sixthResult.allowed).toBe(false);
    expect(sixthResult.decision).toBe("BLOCKED_LOOP");
    expect(sixthResult.burstExceeded).toBe(false);
    expect(sixthResult.internalReason).toContain("5/5");
    expect(sixthResult.publicReason).not.toMatch(/\d/);
  });

  it("treats exact 60,000ms timestamps as inside the window and 60,001ms as expired", () => {
    const boundaryActions = Array.from(
      { length: 5 },
      () => new Date(now.getTime() - RATE_LIMIT_WINDOW_MS)
    );
    const atBoundary = evaluateRefundPolicy({
      agentId: "rogue-loop-01",
      amountCents: 4500,
      rule: BASE_RULE,
      recentActionTimestamps: boundaryActions,
      recentAllowedSpendCents: 0,
      now,
    });
    expect(atBoundary.allowed).toBe(false);
    expect(atBoundary.decision).toBe("BLOCKED_LOOP");

    const expiredActions = Array.from(
      { length: 8 },
      (_, idx) => new Date(now.getTime() - RATE_LIMIT_WINDOW_MS - 1 - idx * 1000)
    );
    const afterBoundary = evaluateRefundPolicy({
      agentId: "rogue-loop-01",
      amountCents: 4500,
      rule: BASE_RULE,
      recentActionTimestamps: expiredActions,
      recentAllowedSpendCents: 0,
      now,
    });
    expect(afterBoundary.allowed).toBe(true);
    expect(afterBoundary.decision).toBe("ALLOWED");
    expect(afterBoundary.recentActionsInWindow).toBe(0);
  });

  it("evaluates global and per-agent kill switches before all other checks with redacted publicReason", () => {
    const globalKilled = evaluateRefundPolicy({
      agentId: "support-agent-01",
      agentKilled: false,
      amountCents: 2500,
      rule: { ...BASE_RULE, globalKillSwitch: true },
      recentActionTimestamps: [],
      recentAllowedSpendCents: 0,
      now,
    });
    expect(globalKilled.allowed).toBe(false);
    expect(globalKilled.decision).toBe("BLOCKED_KILL_SWITCH");
    expect(globalKilled.publicReason).not.toMatch(/\d/);

    const agentKilled = evaluateRefundPolicy({
      agentId: "support-agent-01",
      agentKilled: true,
      amountCents: 2500,
      rule: BASE_RULE,
      recentActionTimestamps: [],
      recentAllowedSpendCents: 0,
      now,
    });
    expect(agentKilled.allowed).toBe(false);
    expect(agentKilled.decision).toBe("BLOCKED_KILL_SWITCH");
    expect(agentKilled.internalReason).toContain("support-agent-01");
    expect(agentKilled.publicReason).not.toMatch(/\d/);
  });

  it("trips anti-enumeration BLOCKED_LOOP when totalRequestsInWindow hits burst cap", () => {
    const result = evaluateRefundPolicy({
      agentId: "rogue-probe-01",
      amountCents: 4500,
      rule: BASE_RULE,
      recentActionTimestamps: [],
      totalRequestsInWindow: 15,
      recentAllowedSpendCents: 0,
      now,
    });

    expect(result.allowed).toBe(false);
    expect(result.decision).toBe("BLOCKED_LOOP");
    expect(result.burstExceeded).toBe(true);
    expect(result.internalReason).toContain("anti-enumeration burst limit");
    expect(result.publicReason).not.toMatch(/\d/);
  });

  it("evaluates the loop circuit breaker before the refund cap check", () => {
    const fiveRecent = Array.from(
      { length: 5 },
      (_, idx) => new Date(now.getTime() - (idx + 1) * 1000)
    );
    const result = evaluateRefundPolicy({
      agentId: "rogue-loop-01",
      amountCents: 40000,
      rule: BASE_RULE,
      recentActionTimestamps: fiveRecent,
      recentAllowedSpendCents: 0,
      now,
    });

    expect(result.allowed).toBe(false);
    expect(result.decision).toBe("BLOCKED_LOOP");
  });

  it("rejects non-positive and non-integer amountCents with BLOCKED_POLICY", () => {
    for (const invalidAmount of [0, -100, 45.5, Number.NaN]) {
      const result = evaluateRefundPolicy({
        agentId: "support-agent-01",
        amountCents: invalidAmount,
        rule: BASE_RULE,
        recentActionTimestamps: [],
        recentAllowedSpendCents: 0,
        now,
      });

      expect(result.allowed).toBe(false);
      expect(result.decision).toBe("BLOCKED_POLICY");
      expect(result.publicReason).not.toMatch(/\d/);
    }
  });

  it("fails closed with BLOCKED_POLICY when rule is null or inactive", () => {
    const nullRuleResult = evaluateRefundPolicy({
      agentId: "support-agent-01",
      amountCents: 2500,
      rule: null,
      recentActionTimestamps: [],
      recentAllowedSpendCents: 0,
      now,
    });
    expect(nullRuleResult.allowed).toBe(false);
    expect(nullRuleResult.decision).toBe("BLOCKED_POLICY");

    const inactiveRuleResult = evaluateRefundPolicy({
      agentId: "support-agent-01",
      amountCents: 2500,
      rule: { ...BASE_RULE, active: false },
      recentActionTimestamps: [],
      recentAllowedSpendCents: 0,
      now,
    });
    expect(inactiveRuleResult.allowed).toBe(false);
    expect(inactiveRuleResult.decision).toBe("BLOCKED_POLICY");
  });

  it("escalates refunds between maxRefundCents and hardBlockRefundCents as PENDING_APPROVAL and hard-blocks above hardBlockRefundCents", () => {
    const tieredRule: PolicyRuleData = {
      ...BASE_RULE,
      maxRefundCents: 15000,
      hardBlockRefundCents: 30000,
      maxRollingSpendCents: 50000,
    };

    const escalated = evaluateRefundPolicy({
      agentId: "support-agent-01",
      amountCents: 22500,
      rule: tieredRule,
      recentActionTimestamps: [],
      recentAllowedSpendCents: 0,
      now,
    });
    expect(escalated.allowed).toBe(false);
    expect(escalated.decision).toBe("PENDING_APPROVAL");
    expect(escalated.internalReason).toContain("$225.00");
    expect(escalated.publicReason).not.toMatch(/\d/);

    const hardBlocked = evaluateRefundPolicy({
      agentId: "rogue-agent-01",
      amountCents: 30001,
      rule: tieredRule,
      recentActionTimestamps: [],
      recentAllowedSpendCents: 0,
      now,
    });
    expect(hardBlocked.allowed).toBe(false);
    expect(hardBlocked.decision).toBe("BLOCKED_POLICY");
    expect(hardBlocked.publicReason).not.toMatch(/\d/);

    const budgetBlocked = evaluateRefundPolicy({
      agentId: "support-agent-01",
      amountCents: 22500,
      rule: tieredRule,
      recentActionTimestamps: [],
      recentAllowedSpendCents: 30000,
      now,
    });
    expect(budgetBlocked.allowed).toBe(false);
    expect(budgetBlocked.decision).toBe("BLOCKED_BUDGET");
  });
});
