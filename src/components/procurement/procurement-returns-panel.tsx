"use client";

import { useEffect, useMemo, useState } from "react";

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
  formatMoney,
  type ProcurementPanelProps,
  SUBTLE_BUTTON_CLASS,
} from "@/components/procurement/procurement-types";

const STATUS_TONE: Record<string, "neutral" | "success" | "warning" | "danger" | "info"> = {
  draft: "warning",
  approved: "success",
  cancelled: "neutral",
};

const STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  approved: "Approved",
  cancelled: "Cancelled",
};

export function ReturnsPanel({
  data,
  canWrite,
  busy,
  run,
  selectSupplierInvoice,
  selectSupplierReturn,
}: Pick<
  ProcurementPanelProps,
  | "data"
  | "canWrite"
  | "busy"
  | "run"
  | "selectSupplierInvoice"
  | "selectSupplierReturn"
>) {
  const [invoiceId, setInvoiceId] = useState("");
  const [reason, setReason] = useState("");
  const [creditNoteNo, setCreditNoteNo] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [cancelReason, setCancelReason] = useState("");

  const invoice = data.supplierInvoiceDetail;
  const activeInvoice = invoice && invoice.id === invoiceId ? invoice : null;
  const detail = data.supplierReturnDetail;

  useEffect(() => {
    setQuantities({});
    setReason("");
    setCreditNoteNo("");
  }, [invoiceId]);

  useEffect(() => {
    setCancelReason("");
  }, [detail]);

  const returnableTotal = useMemo(() => {
    if (!activeInvoice) return 0;
    return activeInvoice.lines.reduce((sum, line) => {
      const entered = Number(quantities[line.id] ?? "0");
      return sum + (Number.isFinite(entered) ? entered : 0);
    }, 0);
  }, [activeInvoice, quantities]);

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeInvoice) return;
    const lines = activeInvoice.lines
      .filter((line) => Number(quantities[line.id] ?? "0") > 0)
      .map((line) => ({
        goodsReceiptLineId: line.goodsReceiptLineId,
        quantity: Number(quantities[line.id]),
      }));
    if (lines.length === 0) return;
    const ok = await run(
      "createSupplierReturn",
      {
        supplierInvoiceId: activeInvoice.id,
        reason: reason.trim(),
        creditNoteNo: creditNoteNo.trim() || null,
        lines,
      },
      "Supplier return drafted",
    );
    if (ok) {
      setQuantities({});
      setReason("");
      setCreditNoteNo("");
    }
  }

  return (
    <div className="space-y-4">
      {canWrite ? (
        <Panel
          title="Return goods to a supplier"
          description="Only received and invoiced lines can be returned. The credit note is posted on approval."
        >
          <form onSubmit={create} className="space-y-3">
            <div className="grid gap-3 md:grid-cols-3">
              <Field label="Supplier invoice">
                <select
                  className={INPUT_CLASS}
                  value={invoiceId}
                  onChange={(event) => {
                    setInvoiceId(event.target.value);
                    selectSupplierInvoice(event.target.value);
                  }}
                  required
                >
                  <option value="">Select an invoice</option>
                  {data.supplierInvoices.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.invoiceNo} — {row.supplierName} — {formatMoney(row.amount)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Reason" hint="Short reason for the return, kept in the audit trail.">
                <input
                  className={INPUT_CLASS}
                  value={reason}
                  maxLength={500}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="Damaged on arrival"
                  required
                />
              </Field>
              <Field label="Credit note number" hint="Optional until the supplier issues one.">
                <input
                  className={INPUT_CLASS}
                  value={creditNoteNo}
                  maxLength={64}
                  onChange={(event) => setCreditNoteNo(event.target.value)}
                  placeholder="CN-0001"
                />
              </Field>
            </div>

            {activeInvoice ? (
              <div className="overflow-x-auto">
                <table className={TABLE_CLASS}>
                  <thead>
                    <tr>
                      <th scope="col" className={TH_CLASS}>
                        Item
                      </th>
                      <th scope="col" className={TH_CLASS}>
                        Invoiced
                      </th>
                      <th scope="col" className={TH_CLASS}>
                        Already returned
                      </th>
                      <th scope="col" className={TH_CLASS}>
                        Return now
                      </th>
                      <th scope="col" className={TH_CLASS}>
                        Unit cost
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeInvoice.lines.map((line) => {
                      const returnable = Math.max(
                        line.quantity - (line.returnedQuantity ?? 0),
                        0,
                      );
                      return (
                        <tr key={line.id}>
                          <td className={TD_CLASS}>{line.itemName ?? line.itemId}</td>
                          <td className={`${TD_CLASS} font-mono tabular-nums`}>{line.quantity}</td>
                          <td className={`${TD_CLASS} font-mono tabular-nums`}>
                            {line.returnedQuantity ?? 0}
                          </td>
                          <td className={TD_CLASS}>
                            <input
                              type="number"
                              min={0}
                              max={returnable}
                              inputMode="numeric"
                              disabled={returnable === 0}
                              aria-label={`Quantity to return for ${line.itemName ?? line.itemId}`}
                              className={`${INPUT_CLASS} w-24`}
                              value={quantities[line.id] ?? ""}
                              onChange={(event) =>
                                setQuantities((current) => ({
                                  ...current,
                                  [line.id]: event.target.value,
                                }))
                              }
                            />
                          </td>
                          <td className={`${TD_CLASS} font-mono tabular-nums`}>
                            {formatMoney(line.unitCost ?? "0")}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Choose an invoice to see the lines that can still be returned.
              </p>
            )}

            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-muted-foreground">
                {returnableTotal > 0
                  ? `${returnableTotal} unit(s) selected for return`
                  : "Enter the quantity to return on each line."}
              </p>
              <button
                type="submit"
                className={BUTTON_CLASS}
                disabled={busy || !activeInvoice || returnableTotal === 0 || reason.trim().length < 3}
              >
                Draft return
              </button>
            </div>
          </form>
        </Panel>
      ) : null}

      <Panel
        title="Supplier returns"
        description="Goods returned outwards, with the credit note and stock movement."
        testId="procurement-return-list"
      >
        <div className="overflow-x-auto">
          <table className={TABLE_CLASS}>
            <thead>
              <tr>
                <th scope="col" className={TH_CLASS}>
                  Return
                </th>
                <th scope="col" className={TH_CLASS}>
                  Supplier
                </th>
                <th scope="col" className={TH_CLASS}>
                  Invoice
                </th>
                <th scope="col" className={TH_CLASS}>
                  Status
                </th>
                <th scope="col" className={TH_CLASS}>
                  Total
                </th>
                <th scope="col" className={TH_CLASS}>
                  Created
                </th>
                <th scope="col" className={TH_CLASS}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.supplierReturns.length === 0 ? (
                <EmptyRow colSpan={7} message="No goods have been returned to a supplier yet." />
              ) : (
                data.supplierReturns.map((row) => (
                  <tr key={row.id}>
                    <td className={`${TD_CLASS} font-mono text-xs`}>{row.returnNo}</td>
                    <td className={TD_CLASS}>{row.supplierName}</td>
                    <td className={`${TD_CLASS} font-mono text-xs`}>{row.invoiceNo}</td>
                    <td className={TD_CLASS}>
                      <StatusPill tone={STATUS_TONE[row.status] ?? "neutral"}>
                        {STATUS_LABEL[row.status] ?? row.status}
                      </StatusPill>
                    </td>
                    <td className={`${TD_CLASS} font-mono tabular-nums`}>
                      {formatMoney(row.totalAmount)}
                    </td>
                    <td className={TD_CLASS}>{formatDate(row.createdAt)}</td>
                    <td className={TD_CLASS}>
                      <button
                        type="button"
                        className={SUBTLE_BUTTON_CLASS}
                        onClick={() => selectSupplierReturn(row.id)}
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
          title={`${detail.returnNo} — ${detail.supplierName}`}
          description={detail.reason}
          testId="procurement-return-detail"
        >
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <StatusPill tone={STATUS_TONE[detail.status] ?? "neutral"}>
              {STATUS_LABEL[detail.status] ?? detail.status}
            </StatusPill>
            <span>Invoice {detail.invoiceNo}</span>
            <span>Total {formatMoney(detail.totalAmount)}</span>
            {detail.creditNoteNo ? <span>Credit note {detail.creditNoteNo}</span> : null}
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
                    Quantity
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    Unit cost
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    Line total
                  </th>
                </tr>
              </thead>
              <tbody>
                {detail.lines.map((line) => (
                  <tr key={line.id}>
                    <td className={TD_CLASS}>{line.itemName}</td>
                    <td className={TD_CLASS}>{line.batchNo ?? "—"}</td>
                    <td className={`${TD_CLASS} font-mono tabular-nums`}>{line.quantity}</td>
                    <td className={`${TD_CLASS} font-mono tabular-nums`}>
                      {formatMoney(line.unitCost)}
                    </td>
                    <td className={`${TD_CLASS} font-mono tabular-nums`}>
                      {formatMoney(line.lineTotal)}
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
                onClick={() =>
                  void run(
                    "approveSupplierReturn",
                    { supplierReturnId: detail.id },
                    "Return approved and credit note posted",
                  )
                }
              >
                Approve and post credit
              </button>
              <input
                className={`${INPUT_CLASS} max-w-xs`}
                placeholder="Reason for cancelling"
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
                aria-label="Reason for cancelling this return"
              />
              <button
                type="button"
                className={SUBTLE_BUTTON_CLASS}
                disabled={busy || cancelReason.trim().length < 3}
                onClick={() =>
                  void run(
                    "cancelSupplierReturn",
                    { supplierReturnId: detail.id, reason: cancelReason.trim() },
                    "Return cancelled",
                  )
                }
              >
                Cancel return
              </button>
            </div>
          ) : null}
        </Panel>
      ) : null}
    </div>
  );
}
