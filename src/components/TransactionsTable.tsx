"use client";

import { formatTime, formatUsd, type MockTransactionDTO } from "./types";

interface TransactionsTableProps {
  transactions: MockTransactionDTO[];
  onRefresh: () => Promise<void>;
}

const TXN_STATUS_STYLES: Record<string, string> = {
  PAID: "border-emerald-300 bg-emerald-50 text-emerald-800",
  PARTIALLY_REFUNDED: "border-sky-300 bg-sky-50 text-sky-900",
  REFUNDED: "border-amber-300 bg-amber-50 text-amber-900",
};

export function TransactionsTable({
  transactions,
  onRefresh,
}: TransactionsTableProps) {
  const paidCount = transactions.filter((t) => t.status === "PAID").length;
  const partialCount = transactions.filter(
    (t) => t.status === "PARTIALLY_REFUNDED"
  ).length;
  const refundedCount = transactions.filter(
    (t) => t.status === "REFUNDED"
  ).length;

  return (
    <section className="rounded-lg border border-slate-200 bg-white shadow-xs xl:col-span-5">
      <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-900">
            Mock Transactions
          </h2>
          <p className="text-xs text-slate-500">
            {paidCount} PAID · {partialCount} PARTIAL · {refundedCount} REFUNDED
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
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
              <th className="px-4 py-2.5 text-right">Refunded / Total</th>
              <th className="px-4 py-2.5">Status</th>
              <th className="px-4 py-2.5 text-right">Updated</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {transactions.map((txn) => {
              const statusStyle =
                TXN_STATUS_STYLES[txn.status] ??
                "border-slate-300 bg-slate-100 text-slate-800";
              const refundCount = txn.refunds?.length ?? 0;

              return (
                <tr key={txn.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5">
                    <div className="font-mono text-[11px] font-semibold text-slate-900">
                      {txn.id}
                    </div>
                    <div className="text-slate-500">{txn.customerEmail}</div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono tabular-nums">
                    <div className="font-medium text-slate-950">
                      {formatUsd(txn.refundedCents)} /{" "}
                      {formatUsd(txn.amountCents)}{" "}
                      <span className="text-[10px] text-slate-400">
                        {txn.currency}
                      </span>
                    </div>
                    {refundCount > 0 && (
                      <div className="text-[10px] text-slate-500">
                        {refundCount} refund{refundCount > 1 ? "s" : ""}
                      </div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5">
                    <span
                      className={`inline-flex rounded border px-2 py-0.5 font-mono text-[11px] font-semibold ${statusStyle}`}
                    >
                      {txn.status}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono tabular-nums text-slate-500">
                    {formatTime(txn.updatedAt)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
