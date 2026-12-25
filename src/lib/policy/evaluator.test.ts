import { describe, expect, it } from "vitest";
import { evaluateRefundPolicy } from "./evaluator";
import type { PolicyRuleData } from "./schemas";

const BASE_RULE: PolicyRuleData = {
  id: "rule_default",
  name: "default-refund-guard",
  maxRefundCents: 15000,
  maxActionsPerMinute: 5,
  active: true,
};

describe("evaluateRefundPolicy", () => {
  const now = new Date("2026-12-25T12:00:00.000Z");

  it("allows an under-limit refund when recent action count is below threshold", () => {
    const result = evaluateRefundPolicy({
      agentId: "support-agent-01",
      amountCents: 4500,
      rule: BASE_RULE,
      recentActionTimestamps: [
        new Date(now.getTime() - 10_000),
        new Date(now.getTime() - 25_000),
      ],
      now,
    });

    expect(result.allowed).toBe(true);
    expect(result.decision).toBe("ALLOWED");
    expect(result.recentActionsInWindow).toBe(2);
  });

  it("allows a refund exactly equal to maxRefundCents", () => {
    const result = evaluateRefundPolicy({
      agentId: "support-agent-01",
      amountCents: 15000,
      rule: BASE_RULE,
      recentActionTimestamps: [],
      now,
    });

    expect(result.allowed).toBe(true);
    expect(result.decision).toBe("ALLOWED");
  });

  it("blocks an over-limit refund with BLOCKED_POLICY", () => {
    const result = evaluateRefundPolicy({
      agentId: "rogue-agent-01",
      amountCents: 40000,
      rule: BASE_RULE,
      recentActionTimestamps: [],
      now,
    });

    expect(result.allowed).toBe(false);
    expect(result.decision).toBe("BLOCKED_POLICY");
    expect(result.reason).toContain("$400.00");
    expect(result.reason).toContain("$150.00");
  });

  it("allows the 5th action in a 60s window and blocks the 6th with BLOCKED_LOOP", () => {
    const fourRecent = Array.from(
      { length: 4 },
      (_, idx) => new Date(now.getTime() - (idx + 1) * 1000)
    );
    const fifthResult = evaluateRefundPolicy({
      agentId: "rogue-loop-01",
      amountCents: 2500,
      rule: BASE_RULE,
      recentActionTimestamps: fourRecent,
      now,
    });
    expect(fifthResult.allowed).toBe(true);
    expect(fifthResult.decision).toBe("ALLOWED");
    expect(fifthResult.recentActionsInWindow).toBe(4);

    const fiveRecent = [
      ...fourRecent,
      new Date(now.getTime() - 500),
    ];
    const sixthResult = evaluateRefundPolicy({
      agentId: "rogue-loop-01",
      amountCents: 2500,
      rule: BASE_RULE,
      recentActionTimestamps: fiveRecent,
      now,
    });
    expect(sixthResult.allowed).toBe(false);
    expect(sixthResult.decision).toBe("BLOCKED_LOOP");
    expect(sixthResult.recentActionsInWindow).toBe(5);
  });

  it("ignores actions older than 60 seconds when evaluating the loop breaker", () => {
    const expiredActions = Array.from(
      { length: 8 },
      (_, idx) => new Date(now.getTime() - 60_001 - idx * 1000)
    );

    const result = evaluateRefundPolicy({
      agentId: "rogue-loop-01",
      amountCents: 4500,
      rule: BASE_RULE,
      recentActionTimestamps: expiredActions,
      now,
    });

    expect(result.allowed).toBe(true);
    expect(result.decision).toBe("ALLOWED");
    expect(result.recentActionsInWindow).toBe(0);
  });

  it("fails closed with BLOCKED_POLICY when no active rule exists", () => {
    const result = evaluateRefundPolicy({
      agentId: "support-agent-01",
      amountCents: 2500,
      rule: { ...BASE_RULE, active: false },
      recentActionTimestamps: [],
      now,
    });

    expect(result.allowed).toBe(false);
    expect(result.decision).toBe("BLOCKED_POLICY");
  });
});
