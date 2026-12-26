"use client";

import { formatTime, formatUsd, type PolicyReplayReportDTO } from "./types";

interface PolicyReplayPanelProps {
  report: PolicyReplayReportDTO;
  replaying: boolean;
  onChangeLookback: (lookbackHours: 1 | 24 | 168) => Promise<void>;
  onClose: () => void;
}

const IMPACT_BADGE_STYLES: Record<"NEWLY_BLOCKED" | "NEWLY_ALLOWED", string> =
  {
    NEWLY_BLOCKED: "border-rose-300 bg-rose-50 text-rose-800",
    NEWLY_ALLOWED: "border-emerald-300 bg-emerald-50 text-emerald-800",
  };

export function PolicyReplayPanel({
  report,
  replaying,
  onChangeLookback,
  onClose,
}: PolicyReplayPanelProps) {
  return (
    <section
      aria-label="Historical Policy Replay Report"
      className="rounded-lg border border-indigo-200 bg-white p-5 shadow-xs"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-slate-950">
              Historical Policy Replay Preview
            </h2>
            <span className="inline-flex rounded border border-indigo-300 bg-indigo-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-800">
              LOOKBACK {report.lookbackHours}H
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            Deterministic simulation of candidate rules against past proxy
            requests before saving. Non-policy blocks (kill switch, ownership,
            upstream errors) remain untouched.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start">
          <label className="flex items-center gap-1.5 text-xs text-slate-600">
            <span className="font-medium">Lookback:</span>
            <select
              aria-label="Replay Lookback Horizon"
              disabled={replaying}
              value={String(report.lookbackHours)}
              onChange={(e) => {
                const val = Number(e.target.value);
                if (val === 1 || val === 24 || val === 168) {
                  void onChangeLookback(val);
                }
              }}
              className="rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none disabled:opacity-50"
            >
              <option value="1">1h</option>
              <option value="24">24h</option>
              <option value="168">168h (7d)</option>
            </select>
          </label>

          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:border-slate-900 hover:text-slate-950"
          >
            Dismiss Preview
          </button>
        </div>
      </div>

      {(report.truncated || report.samplesTruncated) && (
        <div
          role="status"
          className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950"
        >
          {report.truncated &&
            "Log scan bounded to the 5,000 most recent records in the selected window. "}
          {report.samplesTruncated &&
            `Showing the first ${report.changedSamples.length} changed records out of ${report.newlyBlockedCount + report.newlyAllowedCount} total diffs.`}
        </div>
      )}

      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
            Evaluated / Scanned
          </div>
          <div className="mt-1 font-mono text-lg font-semibold text-slate-950">
            {report.policyEvaluatedCount} / {report.totalLogsScanned}
          </div>
          <div className="text-[11px] text-slate-500">
            {report.skippedNonPolicyCount} non-policy skipped
          </div>
        </div>

        <div className="rounded-md border border-rose-200 bg-rose-50/70 p-3">
          <div className="text-[11px] font-medium uppercase tracking-wider text-rose-700">
            Newly Blocked
          </div>
          <div className="mt-1 font-mono text-lg font-semibold text-rose-900">
            {report.newlyBlockedCount}
          </div>
          <div className="text-[11px] text-rose-700">
            Previously executed, blocked now
          </div>
        </div>

        <div className="rounded-md border border-emerald-200 bg-emerald-50/70 p-3">
          <div className="text-[11px] font-medium uppercase tracking-wider text-emerald-700">
            Newly Allowed
          </div>
          <div className="mt-1 font-mono text-lg font-semibold text-emerald-900">
            {report.newlyAllowedCount}
          </div>
          <div className="text-[11px] text-emerald-700">
            Previously policy-blocked, allowed now
          </div>
        </div>

        <div className="rounded-md border border-amber-200 bg-amber-50/70 p-3">
          <div className="text-[11px] font-medium uppercase tracking-wider text-amber-800">
            Spend Protected
          </div>
          <div className="mt-1 font-mono text-lg font-semibold text-amber-950">
            {formatUsd(report.wouldBlockSpendSavedCents)}
          </div>
          <div className="text-[11px] text-amber-800">
            {report.unchangedCount} action(s) unchanged
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
        <span className="font-semibold uppercase tracking-wider text-slate-500">
          Candidate Totals:
        </span>
        <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono">
          ALLOWED {report.candidateDecisionCounts.ALLOWED}
        </span>
        <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono">
          PENDING_APPROVAL {report.candidateDecisionCounts.PENDING_APPROVAL ?? 0}
        </span>
        <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono">
          BLOCKED_POLICY {report.candidateDecisionCounts.BLOCKED_POLICY}
        </span>
        <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono">
          BLOCKED_BUDGET {report.candidateDecisionCounts.BLOCKED_BUDGET}
        </span>
        <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono">
          BLOCKED_LOOP {report.candidateDecisionCounts.BLOCKED_LOOP}
        </span>
      </div>

      {report.changedSamples.length === 0 ? (
        <p className="mt-4 rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600">
          No historical policy outcomes changed across the last{" "}
          {report.lookbackHours} hours under these candidate rules.
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto rounded-md border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-3 py-2">Time</th>
                <th className="px-3 py-2">Agent</th>
                <th className="px-3 py-2">Amount</th>
                <th className="px-3 py-2">Actual</th>
                <th className="px-3 py-2">Candidate</th>
                <th className="px-3 py-2">Impact</th>
                <th className="px-3 py-2">Simulated Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {report.changedSamples.map((sample) => (
                <tr key={sample.logId} className="hover:bg-slate-50/70">
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-slate-500">
                    {formatTime(sample.createdAt)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono font-medium text-slate-900">
                    {sample.agentId}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono tabular-nums text-slate-800">
                    {formatUsd(sample.amountCents)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-slate-700">
                    {sample.actualDecision}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-slate-900">
                    {sample.simulatedDecision}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span
                      className={`inline-flex rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${IMPACT_BADGE_STYLES[sample.changeType]}`}
                    >
                      {sample.changeType === "NEWLY_BLOCKED"
                        ? "NEWLY BLOCKED"
                        : "NEWLY ALLOWED"}
                    </span>
                  </td>
                  <td className="max-w-sm px-3 py-2 text-slate-600">
                    {sample.simulatedReason}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
