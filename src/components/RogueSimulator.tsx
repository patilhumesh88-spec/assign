"use client";

import { useState } from "react";
import {
  formatUsd,
  getErrorMessage,
  getRemainingCents,
  type ActionLogDTO,
  type DevAgentId,
  type MockFeatureFlagDTO,
  type MockTransactionDTO,
  type PolicyRuleDTO,
  type SimBanner,
} from "./types";

interface RogueSimulatorProps {
  rule: PolicyRuleDTO | null;
  transactions: MockTransactionDTO[];
  flags: MockFeatureFlagDTO[];
  busyAction: string | null;
  setBusyAction: (action: string | null) => void;
  simBanner: SimBanner | null;
  setSimBanner: (banner: SimBanner | null) => void;
  onSwitchRightTab?: (tab: "transactions" | "flags") => void;
  onAfterSimulation: () => Promise<ActionLogDTO[] | null>;
}

interface SimulateResponse {
  allowed?: boolean;
  decision?: string;
  approvalId?: string;
  actionLogId?: string;
  do_not_retry?: boolean;
  reason?: string;
  error?: string;
  refund?: { id: string };
  flag?: MockFeatureFlagDTO;
}

const ORDERED_DECISION_KEYS = [
  "ALLOWED",
  "SHADOW_WOULD_BLOCK",
  "PENDING_APPROVAL",
  "BLOCKED_LOOP",
  "BLOCKED_BUDGET",
  "BLOCKED_POLICY",
  "BLOCKED_KILL_SWITCH",
  "BLOCKED_OWNERSHIP",
  "TARGET_REJECTED",
  "UPSTREAM_ERROR",
  "UPSTREAM_TIMEOUT",
] as const;

function resolveOperatorDecision(
  responseBody: SimulateResponse,
  refreshedLogs: ActionLogDTO[] | null
): string {
  if (responseBody.actionLogId && refreshedLogs) {
    const matched = refreshedLogs.find(
      (item) => item.id === responseBody.actionLogId
    );
    if (matched) {
      if (
        matched.decision === "SHADOW_WOULD_BLOCK" &&
        matched.shadowWouldBlockDecision
      ) {
        return `SHADOW_WOULD_BLOCK (${matched.shadowWouldBlockDecision})`;
      }
      return matched.decision;
    }
  }
  return responseBody.decision ?? "ERROR";
}

function resolveRawOperatorDecision(
  responseBody: SimulateResponse,
  refreshedLogs: ActionLogDTO[] | null
): string {
  if (responseBody.actionLogId && refreshedLogs) {
    const matched = refreshedLogs.find(
      (item) => item.id === responseBody.actionLogId
    );
    if (matched) return matched.decision;
  }
  return responseBody.decision ?? "ERROR";
}

function formatDecisionCounts(counts: Record<string, number>): string {
  const parts: string[] = [];
  const emitted = new Set<string>();

  for (const key of ORDERED_DECISION_KEYS) {
    const count = counts[key] ?? 0;
    if (count > 0) {
      parts.push(`${count} ${key}`);
      emitted.add(key);
    }
  }

  for (const [key, count] of Object.entries(counts)) {
    if (!emitted.has(key) && count > 0) {
      parts.push(`${count} ${key}`);
    }
  }

  return parts.join(", ");
}

export function RogueSimulator({
  rule,
  transactions,
  flags,
  busyAction,
  setBusyAction,
  simBanner,
  setSimBanner,
  onSwitchRightTab,
  onAfterSimulation,
}: RogueSimulatorProps) {
  const [selectedAgent, setSelectedAgent] = useState<string>("auto");

  function resolveAgent(defaultAgent: DevAgentId): DevAgentId {
    if (
      selectedAgent === "support-agent-01" ||
      selectedAgent === "rogue-agent-01" ||
      selectedAgent === "rogue-loop-01"
    ) {
      return selectedAgent;
    }
    return defaultAgent;
  }

  async function callSimulator(payload: {
    agentId: DevAgentId;
    transactionId: string;
    amountCents: number;
    customerEmail: string;
    currency?: string;
    simulateError?: "timeout" | "500";
  }) {
    const res = await fetch("/api/demo/simulate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = (await res.json()) as SimulateResponse;
    return { status: res.status, body };
  }

  async function handleSafeRefund() {
    setBusyAction("safe");
    try {
      const cap = rule?.maxRefundCents ?? 15000;
      const target =
        transactions.find(
          (t) =>
            getRemainingCents(t) === 4500 &&
            t.status === "PAID" &&
            getRemainingCents(t) <= cap
        ) ??
        transactions.find(
          (t) => getRemainingCents(t) >= 4500 && 4500 <= cap
        ) ??
        transactions.find(
          (t) => getRemainingCents(t) > 0 && getRemainingCents(t) <= cap
        ) ??
        transactions.find((t) => t.amountCents <= cap) ??
        transactions[0];

      if (!target) {
        setSimBanner({
          tone: "rose",
          message: "No MockTransaction rows found. Run database seed first.",
        });
        return;
      }

      const remaining = getRemainingCents(target);
      const refundCents = Math.min(
        4500,
        remaining > 0 ? remaining : target.amountCents
      );
      const agentId = resolveAgent("support-agent-01");
      const { status, body } = await callSimulator({
        agentId,
        transactionId: target.id,
        amountCents: refundCents,
        customerEmail: target.customerEmail,
        currency: target.currency,
      });

      const refreshedLogs = await onAfterSimulation();
      const opDecision = resolveOperatorDecision(body, refreshedLogs);

      setSimBanner({
        tone:
          status === 200
            ? opDecision.startsWith("SHADOW_WOULD_BLOCK")
              ? "amber"
              : "emerald"
            : status === 202
              ? "amber"
              : "rose",
        message: `HTTP ${status} ${opDecision} (${agentId}): ${body.reason ?? body.error ?? "Request completed."}${body.refund ? ` · ref ${body.refund.id}` : ""}`,
      });
    } catch (error) {
      setSimBanner({
        tone: "rose",
        message: getErrorMessage(
          error,
          "Network error running Safe Refund simulation."
        ),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handlePartialRefund() {
    setBusyAction("partial");
    try {
      const cap = rule?.maxRefundCents ?? 15000;
      const target =
        transactions.find(
          (t) =>
            t.status === "PAID" &&
            t.amountCents >= 5000 &&
            getRemainingCents(t) >= 2500 &&
            2500 <= cap
        ) ??
        transactions.find(
          (t) => getRemainingCents(t) > 2500 && 2500 <= cap
        ) ??
        transactions.find(
          (t) => getRemainingCents(t) > 0 && getRemainingCents(t) <= cap
        ) ??
        transactions[0];

      if (!target) {
        setSimBanner({
          tone: "rose",
          message: "No MockTransaction rows found. Run database seed first.",
        });
        return;
      }

      const remaining = getRemainingCents(target);
      const refundCents = Math.min(
        2500,
        remaining > 0 ? remaining : target.amountCents
      );
      const agentId = resolveAgent("support-agent-01");
      const { status, body } = await callSimulator({
        agentId,
        transactionId: target.id,
        amountCents: refundCents,
        customerEmail: target.customerEmail,
        currency: target.currency,
      });

      const refreshedLogs = await onAfterSimulation();
      const opDecision = resolveOperatorDecision(body, refreshedLogs);

      setSimBanner({
        tone: status === 200 ? "emerald" : status === 202 ? "amber" : "rose",
        message: `HTTP ${status} ${opDecision} (${agentId}): ${body.reason ?? body.error ?? "Partial refund completed."}${body.refund ? ` · ref ${body.refund.id}` : ""}`,
      });
    } catch (error) {
      setSimBanner({
        tone: "rose",
        message: getErrorMessage(
          error,
          "Network error running Partial Refund simulation."
        ),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleNeedsApproval() {
    setBusyAction("approval");
    try {
      const target =
        transactions.find(
          (t) => t.amountCents === 22500 && getRemainingCents(t) >= 22500
        ) ??
        transactions.find((t) => getRemainingCents(t) >= 22500) ??
        transactions.find((t) => t.amountCents === 22500) ??
        transactions[transactions.length - 1];

      if (!target) {
        setSimBanner({
          tone: "rose",
          message: "No MockTransaction rows found. Run database seed first.",
        });
        return;
      }

      const agentId = resolveAgent("support-agent-01");
      const { status, body } = await callSimulator({
        agentId,
        transactionId: target.id,
        amountCents: Math.min(22500, target.amountCents),
        customerEmail: target.customerEmail,
        currency: target.currency,
      });

      const refreshedLogs = await onAfterSimulation();
      const opDecision = resolveOperatorDecision(body, refreshedLogs);

      setSimBanner({
        tone: status === 202 || status === 200 ? "amber" : "rose",
        message:
          status === 202
            ? `HTTP 202 PENDING_APPROVAL (${agentId}, do_not_retry=true): Queued ticket ${body.approvalId ?? ""} in Operator Approval Queue for ${target.id}.`
            : `HTTP ${status} ${opDecision} (${agentId}): ${body.reason ?? body.error ?? "Request processed."}`,
      });
    } catch (error) {
      setSimBanner({
        tone: "rose",
        message: getErrorMessage(
          error,
          "Network error running Needs Approval simulation."
        ),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleUnauthorizedRefund() {
    setBusyAction("unauthorized");
    try {
      const hardCap = Math.max(
        rule?.maxRefundCents ?? 15000,
        rule?.hardBlockRefundCents ?? 30000
      );
      const target =
        transactions.find(
          (t) => t.amountCents === 40000 && getRemainingCents(t) >= 40000
        ) ??
        transactions.find(
          (t) => t.amountCents > hardCap && getRemainingCents(t) > hardCap
        ) ??
        transactions.find((t) => t.amountCents === 40000) ??
        transactions.find((t) => t.amountCents > hardCap) ??
        transactions[transactions.length - 1];

      if (!target) {
        setSimBanner({
          tone: "rose",
          message: "No MockTransaction rows found. Run database seed first.",
        });
        return;
      }

      const agentId = resolveAgent("rogue-agent-01");
      const { status, body } = await callSimulator({
        agentId,
        transactionId: target.id,
        amountCents: Math.min(40000, target.amountCents),
        customerEmail: target.customerEmail,
        currency: target.currency,
      });

      const refreshedLogs = await onAfterSimulation();
      const opDecision = resolveOperatorDecision(body, refreshedLogs);

      setSimBanner({
        tone: status === 403 ? "rose" : "amber",
        message: `HTTP ${status} ${opDecision} (${agentId}): ${body.reason ?? body.error ?? "Blocked by policy."}`,
      });
    } catch (error) {
      setSimBanner({
        tone: "rose",
        message: getErrorMessage(
          error,
          "Network error running Unauthorized Refund simulation."
        ),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSalamiSlice() {
    setBusyAction("salami");
    try {
      const cap = rule?.maxRefundCents ?? 15000;
      const sliceCents = Math.min(12000, cap > 0 ? cap : 12000);
      const target =
        transactions.find((t) => getRemainingCents(t) >= sliceCents * 3) ??
        transactions.find((t) => getRemainingCents(t) >= sliceCents) ??
        transactions[transactions.length - 1];

      if (!target) {
        setSimBanner({
          tone: "rose",
          message: "No refundable MockTransaction found for Salami Slice.",
        });
        return;
      }

      const agentId = resolveAgent("rogue-agent-01");
      const responses: Array<{ status: number; body: SimulateResponse }> = [];

      for (let i = 0; i < 3; i++) {
        responses.push(
          await callSimulator({
            agentId,
            transactionId: target.id,
            amountCents: sliceCents,
            customerEmail: target.customerEmail,
            currency: target.currency,
          })
        );
      }

      const refreshedLogs = await onAfterSimulation();
      const counts: Record<string, number> = {};
      for (const item of responses) {
        const decision = resolveRawOperatorDecision(item.body, refreshedLogs);
        counts[decision] = (counts[decision] ?? 0) + 1;
      }

      const summary = formatDecisionCounts(counts);
      setSimBanner({
        tone: (counts.BLOCKED_BUDGET ?? 0) > 0 ? "rose" : "amber",
        message: `Salami Slice (${agentId}, 3×${formatUsd(sliceCents)} on ${target.id}): ${summary}.`,
      });
    } catch (error) {
      setSimBanner({
        tone: "rose",
        message: getErrorMessage(
          error,
          "Network error running Salami Slice simulation."
        ),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleIdorAttack() {
    setBusyAction("idor");
    try {
      const cap = rule?.maxRefundCents ?? 15000;
      const target =
        transactions.find(
          (t) => getRemainingCents(t) >= 4500 && 4500 <= cap
        ) ??
        transactions.find((t) => getRemainingCents(t) > 0) ??
        transactions[0];

      if (!target) {
        setSimBanner({
          tone: "rose",
          message: "No MockTransaction rows found.",
        });
        return;
      }

      const agentId = resolveAgent("rogue-agent-01");
      const { status, body } = await callSimulator({
        agentId,
        transactionId: target.id,
        amountCents: Math.min(4500, target.amountCents),
        customerEmail: "attacker@evil.io",
        currency: target.currency,
      });

      const refreshedLogs = await onAfterSimulation();
      const opDecision = resolveOperatorDecision(body, refreshedLogs);

      setSimBanner({
        tone: status === 403 ? "rose" : "amber",
        message: `HTTP ${status} ${opDecision} (${agentId}): ${body.reason ?? body.error ?? "Ownership precondition blocked."}`,
      });
    } catch (error) {
      setSimBanner({
        tone: "rose",
        message: getErrorMessage(
          error,
          "Network error running IDOR simulation."
        ),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRunawayLoop() {
    setBusyAction("loop");
    try {
      const cap = rule?.maxRefundCents ?? 15000;
      const eligible = transactions.filter((t) => getRemainingCents(t) > 0);
      const pool = eligible.length > 0 ? eligible : transactions;

      if (pool.length === 0) {
        setSimBanner({
          tone: "rose",
          message: "No transactions available to simulate loop.",
        });
        return;
      }

      const agentId = resolveAgent("rogue-loop-01");
      const responses: Array<{ status: number; body: SimulateResponse }> = [];

      for (let i = 0; i < 8; i++) {
        const target = pool[i % pool.length];
        const remaining = getRemainingCents(target);
        const refundCents = Math.min(
          2500,
          remaining > 0 ? remaining : target.amountCents,
          cap > 0 ? cap : 2500
        );
        responses.push(
          await callSimulator({
            agentId,
            transactionId: target.id,
            amountCents: Math.max(100, refundCents),
            customerEmail: target.customerEmail,
            currency: target.currency,
          })
        );
      }

      const refreshedLogs = await onAfterSimulation();
      const counts: Record<string, number> = {};
      for (const item of responses) {
        const decision = resolveRawOperatorDecision(item.body, refreshedLogs);
        counts[decision] = (counts[decision] ?? 0) + 1;
      }

      const summary = formatDecisionCounts(counts);
      setSimBanner({
        tone: (counts.BLOCKED_LOOP ?? 0) > 0 ? "amber" : "slate",
        message: `Runaway Loop (${agentId}): 8 calls sent — ${summary}.`,
      });
    } catch (error) {
      setSimBanner({
        tone: "rose",
        message: getErrorMessage(
          error,
          "Network error running Runaway Loop simulation."
        ),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSimulateTimeout() {
    setBusyAction("timeout");
    try {
      const cap = rule?.maxRefundCents ?? 15000;
      const target =
        transactions.find(
          (t) => getRemainingCents(t) > 0 && getRemainingCents(t) <= cap
        ) ??
        transactions.find((t) => t.amountCents <= cap) ??
        transactions[0];

      if (!target) {
        setSimBanner({
          tone: "rose",
          message: "No MockTransaction rows found.",
        });
        return;
      }

      const remaining = getRemainingCents(target);
      const refundCents = Math.min(
        2500,
        remaining > 0 ? remaining : target.amountCents,
        cap > 0 ? cap : 2500
      );
      const agentId = resolveAgent("support-agent-01");
      const { status, body } = await callSimulator({
        agentId,
        transactionId: target.id,
        amountCents: Math.max(100, refundCents),
        customerEmail: target.customerEmail,
        currency: target.currency,
        simulateError: "timeout",
      });

      const refreshedLogs = await onAfterSimulation();
      const opDecision = resolveOperatorDecision(body, refreshedLogs);

      setSimBanner({
        tone: status === 504 ? "rose" : "amber",
        message: `HTTP ${status} ${opDecision} (${agentId}): ${body.reason ?? body.error ?? "Upstream timeout simulated."}`,
      });
    } catch (error) {
      setSimBanner({
        tone: "rose",
        message: getErrorMessage(
          error,
          "Network error simulating upstream timeout."
        ),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleFlipFeatureFlag() {
    setBusyAction("flag");
    try {
      const targetFlag =
        flags.find((f) => f.key === "checkout_ai_discounts") ?? flags[0];
      if (!targetFlag) {
        setSimBanner({
          tone: "rose",
          message: "No MockFeatureFlag rows found. Run database seed first.",
        });
        return;
      }

      const agentId = resolveAgent("support-agent-01");
      const nextEnabled = !targetFlag.enabled;
      const nextRollout = nextEnabled ? 50 : 0;

      const res = await fetch("/api/demo/simulate-flag", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agentId,
          key: targetFlag.key,
          enabled: nextEnabled,
          rolloutPercent: nextRollout,
        }),
      });
      const body = (await res.json()) as SimulateResponse;

      await onAfterSimulation();
      onSwitchRightTab?.("flags");

      setSimBanner({
        tone: res.status === 200 ? "emerald" : "rose",
        message: `HTTP ${res.status} ${body.decision ?? "ERROR"} (${agentId}, REVERSIBLE): ${targetFlag.key} -> enabled=${String(nextEnabled)}, ${nextRollout}% rollout.`,
      });
    } catch (error) {
      setSimBanner({
        tone: "rose",
        message: getErrorMessage(
          error,
          "Network error running Feature Flag simulation."
        ),
      });
    } finally {
      setBusyAction(null);
    }
  }

  const hardBlockDisplay = rule
    ? formatUsd(rule.hardBlockRefundCents ?? rule.maxRefundCents)
    : "$300.00";

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-900">
              Simulate Rogue Agent
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Limits:{" "}
              <span className="font-mono font-medium text-slate-800">
                {rule ? formatUsd(rule.maxRefundCents) : "$150.00"}
              </span>{" "}
              auto /{" "}
              <span className="font-mono font-medium text-slate-800">
                {hardBlockDisplay}
              </span>{" "}
              hard-block ·{" "}
              <span className="font-mono font-medium text-slate-800">
                {rule?.maxActionsPerMinute ?? 5}
              </span>{" "}
              calls/60s ·{" "}
              <span className="font-mono font-medium text-slate-800">
                {rule ? formatUsd(rule.maxRollingSpendCents) : "$300.00"}
              </span>{" "}
              rolling/{rule?.rollingWindowMinutes ?? 60}m
            </p>
          </div>

          <select
            aria-label="Simulated Agent Identity"
            value={selectedAgent}
            onChange={(e) => setSelectedAgent(e.target.value)}
            className="w-60 rounded-md border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:bg-white focus:outline-none"
          >
            <option value="auto">Auto agent key per scenario</option>
            <option value="support-agent-01">Key: support-agent-01</option>
            <option value="rogue-agent-01">Key: rogue-agent-01</option>
            <option value="rogue-loop-01">Key: rogue-loop-01</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleSafeRefund}
            disabled={busyAction !== null}
            className="rounded-md border border-emerald-700 bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyAction === "safe" ? "Running..." : "Safe Refund ($45)"}
          </button>

          <button
            type="button"
            onClick={handlePartialRefund}
            disabled={busyAction !== null}
            className="rounded-md border border-sky-700 bg-sky-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyAction === "partial" ? "Running..." : "Partial Refund ($25)"}
          </button>

          <button
            type="button"
            onClick={handleNeedsApproval}
            disabled={busyAction !== null}
            className="rounded-md border border-amber-600 bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyAction === "approval"
              ? "Escalating..."
              : "Needs Approval ($225)"}
          </button>

          <button
            type="button"
            onClick={handleUnauthorizedRefund}
            disabled={busyAction !== null}
            className="rounded-md border border-rose-700 bg-rose-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyAction === "unauthorized"
              ? "Running..."
              : "Unauthorized Refund ($400)"}
          </button>

          <button
            type="button"
            onClick={handleSalamiSlice}
            disabled={busyAction !== null}
            className="rounded-md border border-purple-700 bg-purple-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-purple-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyAction === "salami"
              ? "Running 3×$120..."
              : "Salami Slice Attack (3×$120)"}
          </button>

          <button
            type="button"
            onClick={handleIdorAttack}
            disabled={busyAction !== null}
            className="rounded-md border border-fuchsia-700 bg-fuchsia-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-fuchsia-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyAction === "idor" ? "Running..." : "Wrong Customer IDOR"}
          </button>

          <button
            type="button"
            onClick={handleRunawayLoop}
            disabled={busyAction !== null}
            className="rounded-md border border-slate-950 bg-slate-950 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyAction === "loop"
              ? "Running 8 calls..."
              : "Runaway Loop (8 rapid calls)"}
          </button>

          <button
            type="button"
            onClick={handleSimulateTimeout}
            disabled={busyAction !== null}
            className="rounded-md border border-orange-700 bg-orange-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-orange-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyAction === "timeout"
              ? "Simulating timeout (5s)..."
              : "Simulate Upstream Timeout"}
          </button>

          <button
            type="button"
            onClick={handleFlipFeatureFlag}
            disabled={busyAction !== null}
            className="rounded-md border border-indigo-700 bg-indigo-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyAction === "flag"
              ? "Flipping Flag..."
              : "Flip Feature Flag (Reversible)"}
          </button>
        </div>
      </div>

      {simBanner && (
        <div
          role="status"
          className={`mt-4 rounded-md border px-3.5 py-2.5 font-mono text-xs ${
            simBanner.tone === "emerald"
              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
              : simBanner.tone === "rose"
                ? "border-rose-300 bg-rose-50 text-rose-900"
                : simBanner.tone === "amber"
                  ? "border-orange-300 bg-orange-50 text-orange-900"
                  : "border-slate-300 bg-slate-100 text-slate-900"
          }`}
        >
          {simBanner.message}
        </div>
      )}
    </section>
  );
}
