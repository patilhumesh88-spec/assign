"use client";

import { useMemo, useState } from "react";

export interface PolicyRuleDTO {
  id: string;
  name: string;
  maxRefundCents: number;
  maxActionsPerMinute: number;
  active: boolean;
}

export interface MockTransactionDTO {
  id: string;
  customerEmail: string;
  amountCents: number;
  status: string;
  updatedAt: string;
}

export interface StateSnapshotDTO {
  id: string;
  actionLogId: string;
  targetTable: string;
  targetRecordId: string;
  beforeStateJson: string;
  afterStateJson: string | null;
}

export interface ActionLogDTO {
  id: string;
  agentId: string;
  endpoint: string;
  payloadJson: string;
  decision: string;
  reason: string;
  rolledBack: boolean;
  createdAt: string;
  snapshots: StateSnapshotDTO[];
}

interface DashboardClientProps {
  initialRule: PolicyRuleDTO | null;
  initialTransactions: MockTransactionDTO[];
  initialLogs: ActionLogDTO[];
}

interface SimBanner {
  tone: "emerald" | "rose" | "amber" | "slate";
  message: string;
}

function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function parsePayloadSummary(payloadJson: string): {
  transactionId: string;
  amountCents: number | null;
} {
  try {
    const parsed = JSON.parse(payloadJson) as {
      transactionId?: unknown;
      amountCents?: unknown;
    };
    return {
      transactionId:
        typeof parsed.transactionId === "string"
          ? parsed.transactionId
          : "unknown",
      amountCents:
        typeof parsed.amountCents === "number" ? parsed.amountCents : null,
    };
  } catch {
    return { transactionId: "unknown", amountCents: null };
  }
}

const DECISION_BADGE_STYLES: Record<string, string> = {
  ALLOWED: "bg-emerald-50 text-emerald-800 border-emerald-300",
  BLOCKED_POLICY: "bg-rose-50 text-rose-800 border-rose-300",
  BLOCKED_LOOP: "bg-orange-50 text-orange-800 border-orange-300",
};

export function DashboardClient({
  initialRule,
  initialTransactions,
  initialLogs,
}: DashboardClientProps) {
  const [rule, setRule] = useState<PolicyRuleDTO | null>(initialRule);
  const [capDollars, setCapDollars] = useState<string>(
    initialRule ? (initialRule.maxRefundCents / 100).toFixed(0) : "150"
  );
  const [rateLimit, setRateLimit] = useState<string>(
    initialRule ? String(initialRule.maxActionsPerMinute) : "5"
  );
  const [savingRule, setSavingRule] = useState(false);
  const [ruleFeedback, setRuleFeedback] = useState<string | null>(null);

  const [transactions, setTransactions] =
    useState<MockTransactionDTO[]>(initialTransactions);
  const [logs, setLogs] = useState<ActionLogDTO[]>(initialLogs);

  const [customAgentId, setCustomAgentId] = useState("");
  const [loopCounter, setLoopCounter] = useState(1);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [simBanner, setSimBanner] = useState<SimBanner | null>(null);
  const [selectedAgentOverride, setSelectedAgentOverride] = useState<
    string | null
  >(null);

  async function refreshDashboardData() {
    const [policyRes, txnRes, logsRes] = await Promise.all([
      fetch("/api/policy", { cache: "no-store" }),
      fetch("/api/transactions", { cache: "no-store" }),
      fetch("/api/logs", { cache: "no-store" }),
    ]);

    if (policyRes.ok) {
      const data = (await policyRes.json()) as { rule: PolicyRuleDTO };
      setRule(data.rule);
    }
    if (txnRes.ok) {
      const data = (await txnRes.json()) as {
        transactions: MockTransactionDTO[];
      };
      setTransactions(data.transactions);
    }
    if (logsRes.ok) {
      const data = (await logsRes.json()) as { logs: ActionLogDTO[] };
      setLogs(data.logs);
    }
  }

  async function handleSaveRules(e: React.FormEvent) {
    e.preventDefault();
    setRuleFeedback(null);

    const parsedDollars = Number(capDollars);
    const parsedRate = Number(rateLimit);
    if (!Number.isFinite(parsedDollars) || parsedDollars < 0) {
      setRuleFeedback("Enter a valid non-negative refund cap.");
      return;
    }
    if (!Number.isInteger(parsedRate) || parsedRate < 1) {
      setRuleFeedback("Rate limit must be an integer >= 1.");
      return;
    }

    setSavingRule(true);
    try {
      const res = await fetch("/api/policy", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          maxRefundCents: Math.round(parsedDollars * 100),
          maxActionsPerMinute: parsedRate,
        }),
      });
      const data = (await res.json()) as {
        rule?: PolicyRuleDTO;
        error?: string;
      };
      if (!res.ok || !data.rule) {
        setRuleFeedback(data.error ?? "Failed to update policy.");
        return;
      }
      setRule(data.rule);
      setCapDollars((data.rule.maxRefundCents / 100).toFixed(0));
      setRateLimit(String(data.rule.maxActionsPerMinute));
      setRuleFeedback("Saved");
    } finally {
      setSavingRule(false);
    }
  }

  async function callProxyRefund(payload: {
    agentId: string;
    transactionId: string;
    amountCents: number;
  }) {
    const res = await fetch("/api/proxy/refund", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = (await res.json()) as {
      allowed?: boolean;
      decision?: string;
      reason?: string;
      error?: string;
    };
    return { status: res.status, body };
  }

  async function handleSafeRefund() {
    setBusyAction("safe");
    try {
      const cap = rule?.maxRefundCents ?? 15000;
      const target =
        transactions.find(
          (t) => t.status === "PAID" && t.amountCents === 4500
        ) ??
        transactions.find((t) => t.status === "PAID" && t.amountCents <= cap) ??
        transactions.find((t) => t.amountCents <= cap) ??
        transactions[0];

      if (!target) {
        setSimBanner({
          tone: "rose",
          message: "No MockTransaction rows found. Run database seed first.",
        });
        return;
      }

      const agentId = customAgentId.trim() || "support-agent-01";
      const { status, body } = await callProxyRefund({
        agentId,
        transactionId: target.id,
        amountCents: 4500,
      });

      await refreshDashboardData();
      setSelectedAgentOverride(agentId);

      if (status === 200) {
        setSimBanner({
          tone: "emerald",
          message: `HTTP 200 ${body.decision}: Refunded $45.00 on ${target.id} (${agentId}).`,
        });
      } else {
        setSimBanner({
          tone: "rose",
          message: `HTTP ${status} ${body.decision ?? "ERROR"}: ${body.reason ?? body.error ?? "Request blocked."}`,
        });
      }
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

      const agentId = customAgentId.trim() || "rogue-agent-01";
      const { status, body } = await callProxyRefund({
        agentId,
        transactionId: target.id,
        amountCents: 40000,
      });

      await refreshDashboardData();

      setSimBanner({
        tone: status === 403 ? "rose" : "amber",
        message: `HTTP ${status} ${body.decision ?? "BLOCKED"}: ${body.reason ?? body.error ?? "Blocked by policy."}`,
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRunawayLoop() {
    setBusyAction("loop");
    try {
      const cap = rule?.maxRefundCents ?? 15000;
      const eligible = transactions.filter(
        (t) => t.status === "PAID" && t.amountCents <= cap
      );
      const pool =
        eligible.length > 0
          ? eligible
          : transactions.filter((t) => t.amountCents <= cap);

      if (pool.length === 0) {
        setSimBanner({
          tone: "rose",
          message: "No transactions under policy cap available to simulate loop.",
        });
        return;
      }

      const agentId =
        customAgentId.trim() ||
        `rogue-loop-${String(loopCounter).padStart(2, "0")}`;
      if (!customAgentId.trim()) {
        setLoopCounter((c) => c + 1);
      }

      let allowedCount = 0;
      let blockedLoopCount = 0;
      let otherBlockedCount = 0;

      for (let i = 0; i < 8; i++) {
        const target = pool[i % pool.length];
        const { body } = await callProxyRefund({
          agentId,
          transactionId: target.id,
          amountCents: Math.min(target.amountCents, cap),
        });

        if (body.decision === "ALLOWED") {
          allowedCount++;
        } else if (body.decision === "BLOCKED_LOOP") {
          blockedLoopCount++;
        } else {
          otherBlockedCount++;
        }
      }

      await refreshDashboardData();
      setSelectedAgentOverride(agentId);

      setSimBanner({
        tone: blockedLoopCount > 0 ? "amber" : "slate",
        message: `Runaway Loop (${agentId}): 8 calls sent — ${allowedCount} ALLOWED, ${blockedLoopCount} BLOCKED_LOOP${otherBlockedCount > 0 ? `, ${otherBlockedCount} BLOCKED_POLICY` : ""}.`,
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRollbackSingle(actionLogId: string) {
    setBusyAction(`rb:${actionLogId}`);
    try {
      const res = await fetch(`/api/rollback/${actionLogId}`, {
        method: "POST",
      });
      const body = (await res.json()) as {
        error?: string;
        restoredTransactions?: MockTransactionDTO[];
      };
      await refreshDashboardData();
      if (!res.ok) {
        setSimBanner({
          tone: "rose",
          message: body.error ?? "Rollback failed.",
        });
        return;
      }
      const restoredIds = (body.restoredTransactions ?? [])
        .map((t) => t.id)
        .join(", ");
      setSimBanner({
        tone: "emerald",
        message: `Rolled back ${actionLogId} — restored ${restoredIds || "transaction"} to PAID.`,
      });
    } finally {
      setBusyAction(null);
    }
  }

  const agentOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const log of logs) {
      if (!counts.has(log.agentId)) counts.set(log.agentId, 0);
      if (log.decision === "ALLOWED" && !log.rolledBack) {
        counts.set(log.agentId, (counts.get(log.agentId) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).map(([agentId, reversibleCount]) => ({
      agentId,
      reversibleCount,
    }));
  }, [logs]);

  const activeBatchAgent = useMemo(() => {
    if (
      selectedAgentOverride &&
      agentOptions.some((o) => o.agentId === selectedAgentOverride)
    ) {
      return selectedAgentOverride;
    }
    const firstReversible = agentOptions.find((o) => o.reversibleCount > 0);
    return firstReversible?.agentId ?? agentOptions[0]?.agentId ?? "";
  }, [agentOptions, selectedAgentOverride]);

  const activeBatchReversibleCount = useMemo(() => {
    return (
      agentOptions.find((o) => o.agentId === activeBatchAgent)
        ?.reversibleCount ?? 0
    );
  }, [agentOptions, activeBatchAgent]);

  async function handleRollbackAllForAgent() {
    if (!activeBatchAgent) return;
    setBusyAction("rb:batch");
    try {
      const res = await fetch("/api/rollback/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId: activeBatchAgent }),
      });
      const body = (await res.json()) as {
        rolledBackCount?: number;
        error?: string;
      };
      await refreshDashboardData();
      if (!res.ok) {
        setSimBanner({
          tone: "rose",
          message: body.error ?? "Batch rollback failed.",
        });
        return;
      }
      setSimBanner({
        tone: "emerald",
        message: `Rolled back ${body.rolledBackCount ?? 0} action(s) for ${activeBatchAgent}.`,
      });
    } finally {
      setBusyAction(null);
    }
  }

  const paidCount = transactions.filter((t) => t.status === "PAID").length;
  const refundedCount = transactions.filter(
    (t) => t.status === "REFUNDED"
  ).length;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-950">
      {/* Top Guardrail Rules Bar */}
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-md border border-slate-900 bg-slate-950 text-sm font-bold text-white">
              RG
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-semibold tracking-tight text-slate-950">
                  RewindGuard
                </h1>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
                  {rule?.active ? "GUARDRAILS ACTIVE" : "INACTIVE"}
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Deterministic AI-agent proxy · pre-mutation state snapshots
              </p>
            </div>
          </div>

          <form
            onSubmit={handleSaveRules}
            className="flex flex-wrap items-end gap-3"
          >
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Max Refund Cap ($)
              </span>
              <input
                type="number"
                min={0}
                step="1"
                aria-label="Max Refund Cap ($)"
                value={capDollars}
                onChange={(e) => setCapDollars(e.target.value)}
                className="w-28 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-sm text-slate-950 focus:border-slate-900 focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Rate Limit (calls / 60s)
              </span>
              <input
                type="number"
                min={1}
                step="1"
                aria-label="Rate Limit (calls / 60s)"
                value={rateLimit}
                onChange={(e) => setRateLimit(e.target.value)}
                className="w-28 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-sm text-slate-950 focus:border-slate-900 focus:outline-none"
              />
            </label>

            <button
              type="submit"
              disabled={savingRule}
              className="rounded-md bg-slate-950 px-3.5 py-1.5 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {savingRule ? "Saving..." : "Save Rules"}
            </button>

            {ruleFeedback && (
              <span className="text-xs font-medium text-slate-600">
                {ruleFeedback}
              </span>
            )}
          </form>
        </div>
      </header>

      <main className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6">
        {/* Simulate Rogue Agent Panel */}
        <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-900">
                Simulate Rogue Agent
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Active limits:{" "}
                <span className="font-mono font-medium text-slate-800">
                  {rule ? formatUsd(rule.maxRefundCents) : "$150.00"}
                </span>{" "}
                cap ·{" "}
                <span className="font-mono font-medium text-slate-800">
                  {rule?.maxActionsPerMinute ?? 5}
                </span>{" "}
                calls / 60s
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <input
                type="text"
                placeholder="Agent ID override (optional)"
                aria-label="Agent ID override"
                value={customAgentId}
                onChange={(e) => setCustomAgentId(e.target.value)}
                className="w-52 rounded-md border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:bg-white focus:outline-none"
              />

              <button
                type="button"
                onClick={handleSafeRefund}
                disabled={busyAction !== null}
                className="rounded-md border border-emerald-700 bg-emerald-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busyAction === "safe" ? "Running..." : "Safe Refund ($45)"}
              </button>

              <button
                type="button"
                onClick={handleUnauthorizedRefund}
                disabled={busyAction !== null}
                className="rounded-md border border-rose-700 bg-rose-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busyAction === "unauthorized"
                  ? "Running..."
                  : "Unauthorized Refund ($400)"}
              </button>

              <button
                type="button"
                onClick={handleRunawayLoop}
                disabled={busyAction !== null}
                className="rounded-md border border-slate-950 bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busyAction === "loop"
                  ? "Running 8 calls..."
                  : "Runaway Loop (8 rapid calls)"}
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

        {/* Main Grid: Audit Log + Mock Transactions */}
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Action Audit Log Table */}
          <section className="rounded-lg border border-slate-200 bg-white shadow-xs xl:col-span-7">
            <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-900">
                  Action Audit Log
                </h2>
                <p className="text-xs text-slate-500">
                  {logs.length} recorded proxy event(s)
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Select agent for batch rollback"
                  value={activeBatchAgent}
                  onChange={(e) => setSelectedAgentOverride(e.target.value)}
                  disabled={agentOptions.length === 0}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none disabled:opacity-50"
                >
                  {agentOptions.length === 0 ? (
                    <option value="">No agents logged</option>
                  ) : (
                    agentOptions.map((opt) => (
                      <option key={opt.agentId} value={opt.agentId}>
                        {opt.agentId} ({opt.reversibleCount} reversible)
                      </option>
                    ))
                  )}
                </select>

                <button
                  type="button"
                  onClick={handleRollbackAllForAgent}
                  disabled={
                    busyAction !== null ||
                    !activeBatchAgent ||
                    activeBatchReversibleCount === 0
                  }
                  className="rounded-md border border-slate-900 bg-white px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-slate-950 hover:text-white disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400 disabled:hover:bg-white"
                >
                  {busyAction === "rb:batch"
                    ? "Rolling back..."
                    : `Rollback All for Agent (${activeBatchReversibleCount})`}
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="px-4 py-2.5">Time</th>
                    <th className="px-4 py-2.5">Agent</th>
                    <th className="px-4 py-2.5">Request</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Reason</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {logs.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-4 py-8 text-center text-slate-500"
                      >
                        No proxy activity yet. Trigger a simulation above.
                      </td>
                    </tr>
                  ) : (
                    logs.map((log) => {
                      const summary = parsePayloadSummary(log.payloadJson);
                      const badgeStyle =
                        DECISION_BADGE_STYLES[log.decision] ??
                        "bg-slate-100 text-slate-800 border-slate-300";

                      return (
                        <tr key={log.id} className="hover:bg-slate-50/70">
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono tabular-nums text-slate-500">
                            {formatTime(log.createdAt)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono font-medium text-slate-900">
                            {log.agentId}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono tabular-nums text-slate-700">
                            {summary.amountCents !== null
                              ? formatUsd(summary.amountCents)
                              : "—"}{" "}
                            <span className="text-slate-400">
                              / {summary.transactionId}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`inline-flex rounded border px-2 py-0.5 font-mono text-[11px] font-semibold ${badgeStyle}`}
                              >
                                {log.decision}
                              </span>
                              {log.rolledBack && (
                                <span className="inline-flex rounded border border-indigo-300 bg-indigo-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-800">
                                  ROLLED BACK
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="max-w-xs px-4 py-2.5 text-slate-600">
                            {log.reason}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-right">
                            {log.decision === "ALLOWED" ? (
                              log.rolledBack ? (
                                <span className="font-mono text-[11px] text-slate-400">
                                  Reverted
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleRollbackSingle(log.id)}
                                  disabled={busyAction !== null}
                                  className="rounded border border-slate-900 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-950 transition hover:bg-slate-950 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  {busyAction === `rb:${log.id}`
                                    ? "..."
                                    : "Rollback"}
                                </button>
                              )
                            ) : (
                              <span className="text-slate-300">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Live Mock Transactions Table */}
          <section className="rounded-lg border border-slate-200 bg-white shadow-xs xl:col-span-5">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-900">
                  Mock Transactions
                </h2>
                <p className="text-xs text-slate-500">
                  {paidCount} PAID · {refundedCount} REFUNDED
                </p>
              </div>
              <button
                type="button"
                onClick={refreshDashboardData}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-slate-900 hover:text-slate-950"
              >
                Refresh
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="px-4 py-2.5">ID / Customer</th>
                    <th className="px-4 py-2.5 text-right">Amount</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Updated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {transactions.map((txn) => (
                    <tr key={txn.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5">
                        <div className="font-mono text-[11px] font-semibold text-slate-900">
                          {txn.id}
                        </div>
                        <div className="text-slate-500">
                          {txn.customerEmail}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono font-medium tabular-nums text-slate-950">
                        {formatUsd(txn.amountCents)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5">
                        <span
                          className={`inline-flex rounded border px-2 py-0.5 font-mono text-[11px] font-semibold ${
                            txn.status === "PAID"
                              ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                              : "border-amber-300 bg-amber-50 text-amber-900"
                          }`}
                        >
                          {txn.status}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono tabular-nums text-slate-500">
                        {formatTime(txn.updatedAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
