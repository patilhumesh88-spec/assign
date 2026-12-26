"use client";

import { useState } from "react";
import {
  formatTime,
  formatUsd,
  type ApprovalRequestDTO,
} from "./types";

interface ApprovalQueuePanelProps {
  approvals: ApprovalRequestDTO[];
  busyAction: string | null;
  onDecideApproval: (input: {
    approvalId: string;
    action: "APPROVE" | "REJECT";
    reviewNote?: string;
  }) => Promise<void>;
}

const APPROVAL_STATUS_STYLES: Record<string, string> = {
  PENDING: "border-amber-300 bg-amber-50 text-amber-900",
  PROCESSING: "border-sky-300 bg-sky-50 text-sky-900",
  APPROVED: "border-emerald-300 bg-emerald-50 text-emerald-800",
  REJECTED: "border-rose-300 bg-rose-50 text-rose-800",
  EXPIRED: "border-slate-300 bg-slate-100 text-slate-700",
  EXECUTION_FAILED: "border-red-400 bg-red-100 text-red-900",
};

export function ApprovalQueuePanel({
  approvals,
  busyAction,
  onDecideApproval,
}: ApprovalQueuePanelProps) {
  const [showResolved, setShowResolved] = useState(false);

  const pendingApprovals = approvals.filter((a) => a.status === "PENDING");
  const resolvedApprovals = approvals.filter((a) => a.status !== "PENDING");

  if (approvals.length === 0) {
    return null;
  }

  const displayed = showResolved ? approvals : pendingApprovals;

  return (
    <section
      aria-label="Human Approval Queue"
      className="rounded-lg border border-amber-300 bg-white p-5 shadow-xs"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-900">
            Operator Approval Queue
          </h2>
          <span className="inline-flex rounded-full border border-amber-300 bg-amber-100 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-amber-950">
            {pendingApprovals.length} PENDING
          </span>
          {resolvedApprovals.length > 0 && (
            <span className="font-mono text-[11px] text-slate-500">
              {resolvedApprovals.length} resolved
            </span>
          )}
        </div>

        {resolvedApprovals.length > 0 && (
          <button
            type="button"
            onClick={() => setShowResolved((prev) => !prev)}
            className="self-start rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:border-slate-900 hover:text-slate-950"
          >
            {showResolved
              ? "Hide Resolved"
              : `Show Resolved (${resolvedApprovals.length})`}
          </button>
        )}
      </div>

      {displayed.length === 0 ? (
        <p className="mt-3 text-xs text-slate-500">
          No pending human approval requests. Toggle &ldquo;Show Resolved&rdquo; to inspect recent decisions.
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto rounded-md border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-3.5 py-2.5">Requested</th>
                <th className="px-3.5 py-2.5">Agent</th>
                <th className="px-3.5 py-2.5">Transaction / Customer</th>
                <th className="px-3.5 py-2.5 text-right">Amount</th>
                <th className="px-3.5 py-2.5">Status</th>
                <th className="px-3.5 py-2.5 text-right">Decision</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {displayed.map((req) => {
                const statusStyle =
                  APPROVAL_STATUS_STYLES[req.status] ??
                  "border-slate-300 bg-slate-100 text-slate-800";
                const isPending = req.status === "PENDING";
                const isBusy = busyAction === `apr:${req.id}`;

                return (
                  <tr key={req.id} className="hover:bg-slate-50/70">
                    <td className="whitespace-nowrap px-3.5 py-2.5 font-mono text-slate-500">
                      <div>{formatTime(req.createdAt)}</div>
                      <div className="text-[10px] text-slate-400">
                        exp {formatTime(req.expiresAt)}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3.5 py-2.5 font-mono font-medium text-slate-900">
                      {req.agentId}
                    </td>
                    <td className="px-3.5 py-2.5">
                      <div className="font-mono text-[11px] font-semibold text-slate-900">
                        {req.transactionId}
                      </div>
                      <div className="text-slate-500">{req.customerEmail}</div>
                    </td>
                    <td className="whitespace-nowrap px-3.5 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-950">
                      {formatUsd(req.amountCents)}{" "}
                      <span className="text-[10px] font-normal text-slate-400">
                        {req.currency}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3.5 py-2.5">
                      <span
                        className={`inline-flex rounded border px-2 py-0.5 font-mono text-[11px] font-semibold ${statusStyle}`}
                      >
                        {req.status}
                      </span>
                      {req.reviewer && (
                        <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                          by {req.reviewer}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3.5 py-2.5 text-right">
                      {isPending ? (
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() =>
                              void onDecideApproval({
                                approvalId: req.id,
                                action: "APPROVE",
                              })
                            }
                            className="rounded border border-emerald-700 bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {isBusy ? "Running..." : "Approve & Execute"}
                          </button>
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() =>
                              void onDecideApproval({
                                approvalId: req.id,
                                action: "REJECT",
                              })
                            }
                            className="rounded border border-rose-700 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-800 transition hover:bg-rose-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Reject
                          </button>
                        </div>
                      ) : (
                        <span className="font-mono text-[11px] text-slate-400">
                          {req.decidedAt ? formatTime(req.decidedAt) : "—"}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
