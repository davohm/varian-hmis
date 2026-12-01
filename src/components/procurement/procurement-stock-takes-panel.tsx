"use client";

import { useEffect, useState } from "react";

import {
  EmptyRow,
  Field,
  INPUT_CLASS,
  Panel,
  StatusPill,
  TABLE_CLASS,
  TD_CLASS,
  TH_CLASS,
} from "@/components/finance/finance-primitives";
import {
  BUTTON_CLASS,
  formatDate,
  type ProcurementPanelProps,
  SUBTLE_BUTTON_CLASS,
} from "@/components/procurement/procurement-types";

const STATUS_TONE: Record<string, "neutral" | "success" | "warning" | "danger" | "info"> = {
  draft: "warning",
  submitted: "info",
  approved: "success",
  cancelled: "neutral",
};

const STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  submitted: "Submitted",
  approved: "Approved",
  cancelled: "Cancelled",
};

export function StockTakesPanel({
  data,
  canWrite,
  busy,
  run,
  selectStockTake,
}: Pick<
  ProcurementPanelProps,
  "data" | "canWrite" | "busy" | "run" | "selectStockTake"
>) {
  const [storeId, setStoreId] = useState("");
  const [description, setDescription] = useState("");
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [cancelReason, setCancelReason] = useState("");

  const detail = data.stockTakeDetail;

  useEffect(() => {
    setCounts(
      Object.fromEntries(
        (detail?.lines ?? []).map((line) => [
          line.id,
          line.countedQuantity === null ? "" : String(line.countedQuantity),
        ]),
      ),
    );
    setCancelReason("");
  }, [detail]);

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!storeId) return;
    const ok = await run(
      "createStockTake",
      { storeId, description: description.trim() || null },
      "Stock take opened with the current system balance",
    );
    if (ok) {
      setStoreId("");
      setDescription("");
    }
  }

  async function saveCounts() {
    if (!detail) return;
    const lines = detail.lines
      .filter((line) => counts[line.id]?.trim() !== "")
      .map((line) => ({ lineId: line.id, countedQuantity: Number(counts[line.id]) }));
    if (lines.length === 0) return;
    await run("recordStockTakeCounts", { stockTakeId: detail.id, lines }, "Counts saved");
  }

  return (
    <div className="space-y-4">
      {canWrite ? (
        <Panel
          title="Open a stock take"
          description="Snapshots every batch on hand so the count can be compared with the ledger."
        >
          <form onSubmit={create} className="grid gap-3 md:grid-cols-[2fr_3fr_auto]">
            <Field label="Store">
              <select
                className={INPUT_CLASS}
                value={storeId}
                onChange={(event) => setStoreId(event.target.value)}
                required
              >
                <option value="">Select a store</option>
                {data.stores.map((store) => (
                  <option key={store.id} value={store.id}>
                    {store.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Description" hint="For example: month-end count for the main store.">
              <input
                className={INPUT_CLASS}
                value={description}
                maxLength={500}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="Month-end count"
              />
            </Field>
            <div className="flex items-end">
              <button type="submit" className={BUTTON_CLASS} disabled={busy}>
                Open count
              </button>
            </div>
          </form>
        </Panel>
      ) : null}

      <Panel
        title="Stock take sheets"
        description="A submitted count is approved by a different person before variances post."
        testId="procurement-stock-take-list"
      >
        <div className="overflow-x-auto">
          <table className={TABLE_CLASS}>
            <thead>
              <tr>
                <th scope="col" className={TH_CLASS}>
                  Sheet
                </th>
                <th scope="col" className={TH_CLASS}>
                  Store
                </th>
                <th scope="col" className={TH_CLASS}>
                  Status
                </th>
                <th scope="col" className={TH_CLASS}>
                  Lines
                </th>
                <th scope="col" className={TH_CLASS}>
                  Variance lines
                </th>
                <th scope="col" className={TH_CLASS}>
                  Net variance
                </th>
                <th scope="col" className={TH_CLASS}>
                  Opened
                </th>
                <th scope="col" className={TH_CLASS}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.stockTakes.length === 0 ? (
                <EmptyRow colSpan={8} message="No stock takes have been opened yet." />
              ) : (
                data.stockTakes.map((row) => (
                  <tr key={row.id}>
                    <td className={TD_CLASS}>
                      <span className="font-mono text-xs">{row.stockTakeNo}</span>
                    </td>
                    <td className={TD_CLASS}>{row.storeName}</td>
                    <td className={TD_CLASS}>
                      <StatusPill tone={STATUS_TONE[row.status] ?? "neutral"}>
                        {STATUS_LABEL[row.status] ?? row.status}
                      </StatusPill>
                    </td>
                    <td className={TD_CLASS}>{row.lineCount}</td>
                    <td className={TD_CLASS}>{row.varianceLines}</td>
                    <td
                      className={`${TD_CLASS} font-mono tabular-nums ${
                        row.netVariance === 0
                          ? ""
                          : row.netVariance > 0
                            ? "text-[var(--status-warning-foreground)]"
                            : "text-[var(--status-critical-foreground)]"
                      }`}
                    >
                      {row.netVariance > 0 ? `+${row.netVariance}` : row.netVariance}
                    </td>
                    <td className={TD_CLASS}>{formatDate(row.createdAt)}</td>
                    <td className={TD_CLASS}>
                      <button
                        type="button"
                        className={SUBTLE_BUTTON_CLASS}
                        onClick={() => selectStockTake(row.id)}
                      >
                        Open
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Panel>

      {detail ? (
        <Panel
          title={`${detail.stockTakeNo} — ${detail.storeName}`}
          description={
            detail.description ??
            "Enter the physical count for each batch, then submit for approval."
          }
          testId="procurement-stock-take-detail"
        >
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <StatusPill tone={STATUS_TONE[detail.status] ?? "neutral"}>
              {STATUS_LABEL[detail.status] ?? detail.status}
            </StatusPill>
            <span>{detail.lineCount} batches</span>
            {detail.submittedAt ? <span>Submitted {formatDate(detail.submittedAt)}</span> : null}
            {detail.approvedAt ? <span>Approved {formatDate(detail.approvedAt)}</span> : null}
            {detail.cancelledReason ? <span>Cancelled: {detail.cancelledReason}</span> : null}
          </div>

          <div className="overflow-x-auto">
            <table className={TABLE_CLASS}>
              <thead>
                <tr>
                  <th scope="col" className={TH_CLASS}>
                    Item
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    Batch
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    Expiry
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    System
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    Counted
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    Variance
                  </th>
                </tr>
              </thead>
              <tbody>
                {detail.lines.map((line) => (
                  <tr key={line.id}>
                    <td className={TD_CLASS}>
                      <span className="font-mono text-xs text-muted-foreground">
                        {line.itemCode}
                      </span>{" "}
                      {line.itemName}
                    </td>
                    <td className={TD_CLASS}>{line.batchNo}</td>
                    <td className={TD_CLASS}>
                      {line.expiryDate ? formatDate(line.expiryDate) : "—"}
                    </td>
                    <td className={`${TD_CLASS} font-mono tabular-nums`}>{line.systemQuantity}</td>
                    <td className={TD_CLASS}>
                      {detail.status === "draft" && canWrite ? (
                        <input
                          type="number"
                          min={0}
                          max={1_000_000}
                          inputMode="numeric"
                          aria-label={`Counted quantity for ${line.itemName} batch ${line.batchNo}`}
                          className={`${INPUT_CLASS} w-24`}
                          value={counts[line.id] ?? ""}
                          onChange={(event) =>
                            setCounts((current) => ({ ...current, [line.id]: event.target.value }))
                          }
                        />
                      ) : (
                        <span className="font-mono tabular-nums">{line.countedQuantity ?? "—"}</span>
                      )}
                    </td>
                    <td className={`${TD_CLASS} font-mono tabular-nums`}>
                      {line.varianceQuantity === null
                        ? "—"
                        : line.varianceQuantity > 0
                          ? `+${line.varianceQuantity}`
                          : line.varianceQuantity}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {canWrite && detail.status === "draft" ? (
            <div className="mt-4 flex flex-wrap items-end gap-2">
              <button
                type="button"
                className={BUTTON_CLASS}
                disabled={busy}
                onClick={() => void saveCounts()}
              >
                Save counts
              </button>
              <button
                type="button"
                className={SUBTLE_BUTTON_CLASS}
                disabled={busy}
                onClick={() =>
                  void run("submitStockTake", { stockTakeId: detail.id }, "Stock take submitted")
                }
              >
                Submit for approval
              </button>
              <input
                className={`${INPUT_CLASS} max-w-xs`}
                placeholder="Reason for cancelling"
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
                aria-label="Reason for cancelling this stock take"
              />
              <button
                type="button"
                className={SUBTLE_BUTTON_CLASS}
                disabled={busy || cancelReason.trim().length < 3}
                onClick={() =>
                  void run(
                    "cancelStockTake",
                    { stockTakeId: detail.id, reason: cancelReason.trim() },
                    "Stock take cancelled",
                  )
                }
              >
                Cancel count
              </button>
            </div>
          ) : null}

          {canWrite && detail.status === "submitted" ? (
            <div className="mt-4 flex flex-wrap items-end gap-2">
              <button
                type="button"
                className={BUTTON_CLASS}
                disabled={busy}
                onClick={() =>
                  void run("approveStockTake", { stockTakeId: detail.id }, "Variances posted")
                }
              >
                Approve and post variances
              </button>
              <input
                className={`${INPUT_CLASS} max-w-xs`}
                placeholder="Reason for cancelling"
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
                aria-label="Reason for cancelling this stock take"
              />
              <button
                type="button"
                className={SUBTLE_BUTTON_CLASS}
                disabled={busy || cancelReason.trim().length < 3}
                onClick={() =>
                  void run(
                    "cancelStockTake",
                    { stockTakeId: detail.id, reason: cancelReason.trim() },
                    "Stock take cancelled",
                  )
                }
              >
                Cancel count
              </button>
            </div>
          ) : null}
        </Panel>
      ) : null}
    </div>
  );
}
