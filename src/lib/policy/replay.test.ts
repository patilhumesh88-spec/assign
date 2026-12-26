import { describe, expect, it } from "vitest";
import { replayPolicyAgainstLogs } from "./replay";

describe("replayPolicyAgainstLogs", () => {
  const t0 = new Date("2026-12-26T00:00:00.000Z");
  const atMinutes = (mins: number) =>
    new Date(t0.getTime() + mins * 60_000);
  const atSeconds = (secs: number) =>
    new Date(t0.getTime() + secs * 1000);

  it("identifies newlyBlocked actions and calculates wouldBlockSpendSavedCents under stricter caps", () => {
    const report = replayPolicyAgainstLogs({
      candidateRule: {
        maxRefundCents: 10000, // $100 tightening from $150
        maxActionsPerMinute: 5,
        maxRollingSpendCents: 30000,
        rollingWindowMinutes: 60,
      },
      logs: [
        {
          id: "log_1",
          agentId: "support-agent-01",
          amountCents: 4500,
          decision: "ALLOWED",
          createdAt: atMinutes(0),
        },
        {
          id: "log_2",
          agentId: "support-agent-01",
          amountCents: 14000,
          decision: "ALLOWED",
          createdAt: atMinutes(1),
        },
        {
          id: "log_3",
          agentId: "rogue-agent-01",
          amountCents: 40000,
          decision: "SHADOW_WOULD_BLOCK",
          createdAt: atMinutes(2),
        },
      ],
    });

    expect(report.totalLogsScanned).toBe(3);
    expect(report.policyEvaluatedCount).toBe(3);
    expect(report.skippedNonPolicyCount).toBe(0);
    expect(report.newlyBlockedCount).toBe(2);
    expect(report.newlyAllowedCount).toBe(0);
    expect(report.unchangedCount).toBe(1);
    expect(report.wouldBlockSpendSavedCents).toBe(54000);
    expect(report.candidateDecisionCounts).toEqual({
      ALLOWED: 1,
      PENDING_APPROVAL: 0,
      BLOCKED_POLICY: 2,
      BLOCKED_BUDGET: 0,
      BLOCKED_LOOP: 0,
    });
    expect(report.changedSamples.map((s) => s.logId)).toEqual(["log_2", "log_3"]);
  });

  it("identifies newlyAllowed actions when loosening limits", () => {
    const report = replayPolicyAgainstLogs({
      candidateRule: {
        maxRefundCents: 50000,
        maxActionsPerMinute: 10,
        maxRollingSpendCents: 100000,
        rollingWindowMinutes: 60,
      },
      logs: [
        {
          id: "log_1",
          agentId: "rogue-agent-01",
          amountCents: 40000,
          decision: "BLOCKED_POLICY",
          createdAt: atMinutes(0),
        },
      ],
    });

    expect(report.newlyBlockedCount).toBe(0);
    expect(report.newlyAllowedCount).toBe(1);
    expect(report.wouldBlockSpendSavedCents).toBe(0);
    expect(report.changedSamples[0]).toMatchObject({
      logId: "log_1",
      actualDecision: "BLOCKED_POLICY",
      simulatedDecision: "ALLOWED",
      changeType: "NEWLY_ALLOWED",
    });
  });

  it("cascades chronological simulated spend accurately when an earlier refund is newly blocked", () => {
    // Under old rule ($250 cap, $250 budget):
    // - log_a ($200) was ALLOWED
    // - log_b ($100) was BLOCKED_BUDGET (200 + 100 > 250)
    // Under candidate rule ($150 cap, $250 budget):
    // - log_a ($200) is NEWLY_BLOCKED (exceeds $150 cap) so simulated spend stays $0
    // - log_b ($100) fits under $150 cap and $250 budget -> NEWLY_ALLOWED!
    // - log_c ($120) also fits ($100 + $120 = $220 <= $250) -> unchanged ALLOWED
    const report = replayPolicyAgainstLogs({
      candidateRule: {
        maxRefundCents: 15000,
        maxActionsPerMinute: 5,
        maxRollingSpendCents: 25000,
        rollingWindowMinutes: 60,
      },
      logs: [
        {
          id: "log_c",
          agentId: "agent-cascade",
          amountCents: 12000,
          decision: "ALLOWED",
          createdAt: atMinutes(4),
        },
        {
          id: "log_a",
          agentId: "agent-cascade",
          amountCents: 20000,
          decision: "ALLOWED",
          createdAt: atMinutes(1),
        },
        {
          id: "log_b",
          agentId: "agent-cascade",
          amountCents: 10000,
          decision: "BLOCKED_BUDGET",
          createdAt: atMinutes(2),
        },
      ],
    });

    expect(report.newlyBlockedCount).toBe(1);
    expect(report.newlyAllowedCount).toBe(1);
    expect(report.unchangedCount).toBe(1);
    expect(report.wouldBlockSpendSavedCents).toBe(20000);
    expect(report.candidateDecisionCounts).toEqual({
      ALLOWED: 2,
      PENDING_APPROVAL: 0,
      BLOCKED_POLICY: 1,
      BLOCKED_BUDGET: 0,
      BLOCKED_LOOP: 0,
    });
  });

  it("skips non-policy logs and tracks simulated 60s rate limits accurately", () => {
    const report = replayPolicyAgainstLogs({
      candidateRule: {
        maxRefundCents: 15000,
        maxActionsPerMinute: 2,
        maxRollingSpendCents: 30000,
        rollingWindowMinutes: 60,
      },
      logs: [
        {
          id: "non_policy_kill",
          agentId: "agent-loop",
          amountCents: 2500,
          decision: "BLOCKED_KILL_SWITCH",
          createdAt: atSeconds(1),
        },
        {
          id: "non_policy_owner",
          agentId: "agent-loop",
          amountCents: 2500,
          decision: "BLOCKED_OWNERSHIP",
          createdAt: atSeconds(2),
        },
        {
          id: "non_policy_target",
          agentId: "agent-loop",
          amountCents: 2500,
          decision: "TARGET_REJECTED",
          createdAt: atSeconds(3),
        },
        {
          id: "non_policy_err",
          agentId: "agent-loop",
          amountCents: 2500,
          decision: "UPSTREAM_ERROR",
          createdAt: atSeconds(4),
        },
        {
          id: "non_policy_timeout",
          agentId: "agent-loop",
          amountCents: null,
          decision: "UPSTREAM_TIMEOUT",
          createdAt: atSeconds(5),
        },
        {
          id: "loop_1",
          agentId: "agent-loop",
          amountCents: 2500,
          decision: "ALLOWED",
          createdAt: atSeconds(10),
        },
        {
          id: "loop_2",
          agentId: "agent-loop",
          amountCents: 2500,
          decision: "ALLOWED",
          createdAt: atSeconds(11),
        },
        {
          id: "loop_3",
          agentId: "agent-loop",
          amountCents: 2500,
          decision: "ALLOWED",
          createdAt: atSeconds(12),
        },
      ],
    });

    // UPSTREAM_ERROR and UPSTREAM_TIMEOUT consume the 2/min slots just like live proxy/refund
    expect(report.totalLogsScanned).toBe(8);
    expect(report.skippedNonPolicyCount).toBe(5);
    expect(report.policyEvaluatedCount).toBe(3);
    expect(report.newlyBlockedCount).toBe(3);
    expect(report.unchangedCount).toBe(0);
    expect(report.wouldBlockSpendSavedCents).toBe(7500);
    expect(report.candidateDecisionCounts.BLOCKED_LOOP).toBe(3);
    expect(report.changedSamples[0]).toMatchObject({
      logId: "loop_1",
      simulatedDecision: "BLOCKED_LOOP",
    });
  });

  it("does not count BLOCKED_KILL_SWITCH, BLOCKED_OWNERSHIP, or TARGET_REJECTED against maxActionsPerMinute", () => {
    const report = replayPolicyAgainstLogs({
      candidateRule: {
        maxRefundCents: 15000,
        maxActionsPerMinute: 2,
        maxRollingSpendCents: 30000,
        rollingWindowMinutes: 60,
      },
      logs: [
        {
          id: "np_kill",
          agentId: "agent-loop-clean",
          amountCents: 2500,
          decision: "BLOCKED_KILL_SWITCH",
          createdAt: atSeconds(1),
        },
        {
          id: "np_owner",
          agentId: "agent-loop-clean",
          amountCents: 2500,
          decision: "BLOCKED_OWNERSHIP",
          createdAt: atSeconds(2),
        },
        {
          id: "np_target",
          agentId: "agent-loop-clean",
          amountCents: 2500,
          decision: "TARGET_REJECTED",
          createdAt: atSeconds(3),
        },
        {
          id: "ok_1",
          agentId: "agent-loop-clean",
          amountCents: 2500,
          decision: "ALLOWED",
          createdAt: atSeconds(10),
        },
        {
          id: "ok_2",
          agentId: "agent-loop-clean",
          amountCents: 2500,
          decision: "ALLOWED",
          createdAt: atSeconds(11),
        },
        {
          id: "blocked_3",
          agentId: "agent-loop-clean",
          amountCents: 2500,
          decision: "ALLOWED",
          createdAt: atSeconds(12),
        },
      ],
    });

    expect(report.skippedNonPolicyCount).toBe(3);
    expect(report.policyEvaluatedCount).toBe(3);
    expect(report.newlyBlockedCount).toBe(1);
    expect(report.unchangedCount).toBe(2);
    expect(report.wouldBlockSpendSavedCents).toBe(2500);
    expect(report.changedSamples[0]).toMatchObject({
      logId: "blocked_3",
      simulatedDecision: "BLOCKED_LOOP",
    });
  });

  it("preserves non-policy BLOCKED_OWNERSHIP probe bursts in the 60s window so subsequent BLOCKED_LOOP logs stay blocked", () => {
    const probeLogs = Array.from({ length: 15 }, (_, idx) => ({
      id: `probe_${idx}`,
      agentId: "probe-agent",
      amountCents: 4500,
      decision: "BLOCKED_OWNERSHIP",
      createdAt: atSeconds(idx),
    }));

    const report = replayPolicyAgainstLogs({
      candidateRule: {
        maxRefundCents: 15000,
        hardBlockRefundCents: 30000,
        maxActionsPerMinute: 5,
        maxRollingSpendCents: 30000,
        rollingWindowMinutes: 60,
      },
      logs: [
        ...probeLogs,
        {
          id: "burst_trip_log",
          agentId: "probe-agent",
          amountCents: 4500,
          decision: "BLOCKED_LOOP",
          createdAt: atSeconds(20),
        },
      ],
    });

    expect(report.skippedNonPolicyCount).toBe(15);
    expect(report.policyEvaluatedCount).toBe(1);
    expect(report.newlyAllowedCount).toBe(0);
    expect(report.unchangedCount).toBe(1);
    expect(report.candidateDecisionCounts.BLOCKED_LOOP).toBe(1);
  });

  it("evaluates PENDING_APPROVAL against hardBlockRefundCents in candidate replay", () => {
    const report = replayPolicyAgainstLogs({
      candidateRule: {
        maxRefundCents: 25000,
        hardBlockRefundCents: 35000,
        maxActionsPerMinute: 5,
        maxRollingSpendCents: 50000,
        rollingWindowMinutes: 60,
      },
      logs: [
        {
          id: "apr_1",
          agentId: "support-agent-01",
          amountCents: 22500,
          decision: "PENDING_APPROVAL",
          createdAt: atMinutes(0),
        },
      ],
    });

    expect(report.newlyAllowedCount).toBe(1);
    expect(report.candidateDecisionCounts.ALLOWED).toBe(1);
    expect(report.changedSamples[0]).toMatchObject({
      logId: "apr_1",
      actualDecision: "PENDING_APPROVAL",
      simulatedDecision: "ALLOWED",
      changeType: "NEWLY_ALLOWED",
    });
  });
});
