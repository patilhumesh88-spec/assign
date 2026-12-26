"use client";

import { useMemo, useState } from "react";
import {
  formatTime,
  formatUsd,
  type ActionLogDTO,
  type ControlPlaneAuditDTO,
} from "./types";

interface AuditLogTableProps {
  logs: ActionLogDTO[];
  totalCount: number;
  nextCursor: string | null;
  controlEvents: ControlPlaneAuditDTO[];
  busyAction: string | null;
  onLoadMore: () => Promise<void>;
  onRollbackSingle: (actionLogId: string) => Promise<void>;
  onRollbackAll: (agentId: string) => Promise<void>;
}

const DECISION_BADGE_STYLES: Record<string, string> = {
  ALLOWED: "bg-emerald-50 text-emerald-800 border-emerald-300",
  APPROVED_EXECUTED: "bg-teal-50 text-teal-900 border-teal-300",
  PENDING_APPROVAL: "bg-amber-50 text-amber-900 border-amber-300",
  SHADOW_WOULD_BLOCK: "bg-amber-100 text-amber-950 border-amber-400",
  BLOCKED_KILL_SWITCH: "bg-rose-100 text-rose-950 border-rose-400",
  BLOCKED_POLICY: "bg-rose-50 text-rose-800 border-rose-300",
  BLOCKED_LOOP: "bg-orange-50 text-orange-800 border-orange-300",
  BLOCKED_BUDGET: "bg-purple-50 text-purple-900 border-purple-300",
  BLOCKED_OWNERSHIP: "bg-fuchsia-50 text-fuchsia-900 border-fuchsia-300",
  TARGET_REJECTED: "bg-amber-50 text-amber-900 border-amber-300",
  UPSTREAM_ERROR: "bg-red-100 text-red-900 border-red-400",
  UPSTREAM_TIMEOUT: "bg-red-100 text-red-900 border-red-400",
};

function parsePayloadSummary(payloadJson: string): {
  label: string;
  target: string;
} {
  try {
    const parsed = JSON.parse(payloadJson) as {
      transactionId?: unknown;
      amountCents?: unknown;
      key?: unknown;
      enabled?: unknown;
      rolloutPercent?: unknown;
    };
    if (typeof parsed.key === "string") {
      return {
        label: `enabled=${String(Boolean(parsed.enabled))} (${typeof parsed.rolloutPercent === "number" ? parsed.rolloutPercent : 0}%)`,
        target: parsed.key,
      };
    }
    return {
      label:
        typeof parsed.amountCents === "number"
          ? formatUsd(parsed.amountCents)
          : "—",
      target:
        typeof parsed.transactionId === "string"
          ? parsed.transactionId
          : "unknown",
    };
  } catch {
    return { label: "—", target: "unknown" };
  }
}

export function AuditLogTable({
  logs,
  totalCount,
  nextCursor,
  controlEvents,
  busyAction,
  onLoadMore,
  onRollbackSingle,
  onRollbackAll,
}: AuditLogTableProps) {
  const [activeTab, setActiveTab] = useState<"proxy" | "control">("proxy");
  const [selectedAgentOverride, setSelectedAgentOverride] = useState<
    string | null
  >(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const reversibleAgentOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const log of logs) {
      if (
        log.reversibility === "REVERSIBLE" &&
        log.decision === "ALLOWED" &&
        !log.rolledBack
      ) {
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
      reversibleAgentOptions.some((o) => o.agentId === selectedAgentOverride)
    ) {
      return selectedAgentOverride;
    }
    return reversibleAgentOptions[0]?.agentId ?? "";
  }, [reversibleAgentOptions, selectedAgentOverride]);

  const activeBatchReversibleCount = useMemo(() => {
    return (
      reversibleAgentOptions.find((o) => o.agentId === activeBatchAgent)
        ?.reversibleCount ?? 0
    );
  }, [reversibleAgentOptions, activeBatchAgent]);

  async function handleLoadMoreClick() {
    setLoadingMore(true);
    try {
      await onLoadMore();
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <section className="rounded-lg border border-slate-200 bg-white shadow-xs xl:col-span-7">
      <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab("proxy")}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === "proxy"
                ? "bg-slate-950 text-white"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            Proxy Action Log ({totalCount})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("control")}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === "control"
                ? "bg-slate-950 text-white"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            Control Plane Audit ({controlEvents.length})
          </button>
        </div>

        {activeTab === "proxy" &&
          (reversibleAgentOptions.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Select agent for batch rollback"
                value={activeBatchAgent}
                onChange={(e) => setSelectedAgentOverride(e.target.value)}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              >
                {reversibleAgentOptions.map((opt) => (
                  <option key={opt.agentId} value={opt.agentId}>
                    {opt.agentId} ({opt.reversibleCount} reversible)
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => onRollbackAll(activeBatchAgent)}
                disabled={
                  busyAction !== null ||
                  !activeBatchAgent ||
                  activeBatchReversibleCount === 0
                }
                className="rounded-md border border-slate-900 bg-white px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-slate-950 hover:text-white disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400"
              >
                {busyAction === "rb:batch"
                  ? "Rolling back..."
                  : `Rollback All (${activeBatchReversibleCount})`}
              </button>
            </div>
          ) : (
            <span className="inline-flex items-center rounded border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px] font-medium text-slate-600">
              NON-REVERSIBLE PAYMENT LEDGER
            </span>
          ))}
      </div>

      {activeTab === "proxy" ? (
        <>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="px-4 py-2.5">Time</th>
                  <th className="px-4 py-2.5">Agent</th>
                  <th className="px-4 py-2.5">Request</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Operator Reason</th>
                  <th className="px-4 py-2.5 text-right">Reversibility</th>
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
                          <div>
                            {summary.label}{" "}
                            <span className="text-slate-400">
                              / {summary.target}
                            </span>
                          </div>
                          {log.upstreamRefundId && (
                            <div className="text-[10px] text-slate-400">
                              ref: {log.upstreamRefundId}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex rounded border px-2 py-0.5 font-mono text-[11px] font-semibold ${badgeStyle}`}
                            >
                              {log.decision}
                            </span>
                            {log.shadowWouldBlockDecision && (
                              <span className="inline-flex rounded border border-indigo-300 bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-800">
                                WOULD: {log.shadowWouldBlockDecision}
                              </span>
                            )}
                            <span className="font-mono text-[10px] text-slate-400">
                              HTTP {log.httpStatus}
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
                          {log.reversibility === "REVERSIBLE" ? (
                            log.decision === "ALLOWED" ? (
                              log.rolledBack ? (
                                <span className="font-mono text-[11px] text-slate-400">
                                  Reverted
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => onRollbackSingle(log.id)}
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
                            )
                          ) : (
                            <span className="inline-flex rounded border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                              NON-REVERSIBLE
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {nextCursor && (
            <div className="border-t border-slate-200 px-5 py-3 text-center">
              <button
                type="button"
                onClick={handleLoadMoreClick}
                disabled={loadingMore}
                className="rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:border-slate-900 hover:text-slate-950 disabled:opacity-50"
              >
                {loadingMore ? "Loading..." : "Load More Logs"}
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="px-4 py-2.5">Time</th>
                <th className="px-4 py-2.5">Actor</th>
                <th className="px-4 py-2.5">Event</th>
                <th className="px-4 py-2.5">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {controlEvents.length === 0 ? (
                <tr>
                  <td
                    colSpan={4}
                    className="px-4 py-8 text-center text-slate-500"
                  >
                    No control plane events recorded yet.
                  </td>
                </tr>
              ) : (
                controlEvents.map((ev) => (
                  <tr key={ev.id} className="hover:bg-slate-50/70">
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono tabular-nums text-slate-500">
                      {formatTime(ev.createdAt)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono font-medium text-slate-900">
                      {ev.actor}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <span className="inline-flex rounded border border-slate-300 bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-800">
                        {ev.eventType}
                      </span>
                    </td>
                    <td className="max-w-md break-all px-4 py-2.5 font-mono text-[11px] text-slate-600">
                      {ev.detailsJson}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
