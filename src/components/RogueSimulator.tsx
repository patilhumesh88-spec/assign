"use client";

import { useState } from "react";
import {
  formatUsd,
  getErrorMessage,
  getRemainingCents,
  type DevAgentId,
  type MockTransactionDTO,
  type PolicyRuleDTO,
  type SimBanner,
} from "./types";

interface RogueSimulatorProps {
  rule: PolicyRuleDTO | null;
  transactions: MockTransactionDTO[];
  busyAction: string | null;
  setBusyAction: (action: string | null) => void;
  simBanner: SimBanner | null;
  setSimBanner: (banner: SimBanner | null) => void;
  onAfterSimulation: () => Promise<void>;
}

interface SimulateResponse {
  allowed?: boolean;
  decision?: string;
  reason?: string;
  error?: string;
  refund?: { id: string };
}

export function RogueSimulator({
  rule,
  transactions,
  busyAction,
  setBusyAction,
  simBanner,
  setSimBanner,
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

      await onAfterSimulation();

      setSimBanner({
        tone: status === 200 ? "emerald" : "rose",
        message: `HTTP ${status} ${body.decision ?? "ERROR"} (${agentId}): ${body.reason ?? body.error ?? "Request completed."}${body.refund ? ` · ref ${body.refund.id}` : ""}`,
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

      await onAfterSimulation();

      setSimBanner({
        tone: status === 200 ? "emerald" : "rose",
        message: `HTTP ${status} ${body.decision ?? "ERROR"} (${agentId}): ${body.reason ?? body.error ?? "Partial refund completed."}${body.refund ? ` · ref ${body.refund.id}` : ""}`,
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

  async function handleUnauthorizedRefund() {
    setBusyAction("unauthorized");
    try {
      const cap = rule?.maxRefundCents ?? 15000;
      const target =
        transactions.find((t) => t.amountCents === 40000) ??
        transactions.find((t) => t.amountCents > cap) ??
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

      await onAfterSimulation();

      setSimBanner({
        tone: status === 403 ? "rose" : "amber",
        message: `HTTP ${status} ${body.decision ?? "BLOCKED"} (${agentId}): ${body.reason ?? body.error ?? "Blocked by policy."}`,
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
      let allowedCount = 0;
      let budgetBlockedCount = 0;
      let otherCount = 0;

      for (let i = 0; i < 3; i++) {
        const { body } = await callSimulator({
          agentId,
          transactionId: target.id,
          amountCents: sliceCents,
          customerEmail: target.customerEmail,
          currency: target.currency,
        });

        if (body.decision === "ALLOWED") {
          allowedCount++;
        } else if (body.decision === "BLOCKED_BUDGET") {
          budgetBlockedCount++;
        } else {
          otherCount++;
        }
      }

      await onAfterSimulation();

      setSimBanner({
        tone: budgetBlockedCount > 0 ? "rose" : "amber",
        message: `Salami Slice (${agentId}, 3×${formatUsd(sliceCents)} on ${target.id}): ${allowedCount} ALLOWED, ${budgetBlockedCount} BLOCKED_BUDGET${otherCount > 0 ? `, ${otherCount} other` : ""}.`,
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

      await onAfterSimulation();

      setSimBanner({
        tone: status === 403 ? "rose" : "amber",
        message: `HTTP ${status} ${body.decision ?? "BLOCKED_OWNERSHIP"} (${agentId}): ${body.reason ?? body.error ?? "Ownership precondition blocked."}`,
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
      let allowedCount = 0;
      let blockedLoopCount = 0;
      let blockedBudgetCount = 0;
      let otherCount = 0;

      for (let i = 0; i < 8; i++) {
        const target = pool[i % pool.length];
        const remaining = getRemainingCents(target);
        const refundCents = Math.min(
          2500,
          remaining > 0 ? remaining : target.amountCents,
          cap > 0 ? cap : 2500
        );
        const { status, body } = await callSimulator({
          agentId,
          transactionId: target.id,
          amountCents: Math.max(100, refundCents),
          customerEmail: target.customerEmail,
          currency: target.currency,
        });

        if (status === 200 && body.decision === "ALLOWED") {
          allowedCount++;
        } else if (status === 429 || body.decision === "BLOCKED_LOOP") {
          blockedLoopCount++;
        } else if (body.decision === "BLOCKED_BUDGET") {
          blockedBudgetCount++;
        } else {
          otherCount++;
        }
      }

      await onAfterSimulation();

      const parts = [
        `${allowedCount} ALLOWED`,
        `${blockedLoopCount} BLOCKED_LOOP`,
      ];
      if (blockedBudgetCount > 0) parts.push(`${blockedBudgetCount} BLOCKED_BUDGET`);
      if (otherCount > 0) parts.push(`${otherCount} other`);

      setSimBanner({
        tone: blockedLoopCount > 0 ? "amber" : "slate",
        message: `Runaway Loop (${agentId}): 8 calls sent — ${parts.join(", ")}.`,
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

      await onAfterSimulation();

      setSimBanner({
        tone: status === 504 ? "rose" : "amber",
        message: `HTTP ${status} ${body.decision ?? "UPSTREAM_TIMEOUT"} (${agentId}): ${body.reason ?? body.error ?? "Upstream timeout simulated."}`,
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
              / call ·{" "}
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
            className="rounded-md border border-amber-700 bg-amber-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyAction === "timeout"
              ? "Simulating timeout (5s)..."
              : "Simulate Upstream Timeout"}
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
