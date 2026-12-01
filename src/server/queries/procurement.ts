import { and, desc, eq, sql } from "drizzle-orm";

import { db } from "@/server/db/client";
import {
  goodsReceiptLines,
  goodsReceipts,
  itemBatches,
  items,
  purchaseOrderLines,
  purchaseOrders,
  purchaseRequisitionApprovals as purchaseRequisitionApprovalsAlias,
  purchaseRequisitionLines,
  purchaseRequisitions,
  reorderLevels,
  rfqLines as rfqLinesAlias,
  rfqs,
  stockBalances,
  stores,
  supplierInvoiceLines,
  supplierInvoices,
  supplierPayments,
  supplierQuotes,
  supplierReturnLines,
  supplierReturns,
  suppliers,
} from "@/server/db/schema";

export type ProcurementDatabase = typeof db;

/* ------------------------------------------------------------------ */
/* Overview                                                            */
/* ------------------------------------------------------------------ */

export interface ProcurementOverview {
  pendingRequisitions: number;
  openPurchaseOrders: number;
  unpaidInvoiceCount: number;
  unpaidInvoiceAmount: string;
  stockValue: string;
  reorderAlerts: number;
}

export async function getProcurementOverview(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<ProcurementOverview> {
  const result = await database.execute(sql`
    SELECT
      (SELECT count(*)::int FROM purchase_requisitions
        WHERE facility_id = ${facilityId}::uuid AND status = 'draft') AS pending_requisitions,
      (SELECT count(*)::int FROM purchase_orders
        WHERE facility_id = ${facilityId}::uuid
          AND status IN ('draft', 'approved', 'partially_received')) AS open_purchase_orders,
      (SELECT count(*)::int FROM supplier_invoices
        WHERE facility_id = ${facilityId}::uuid
          AND amount - credited_amount - paid_amount > 0) AS unpaid_invoice_count,
      (SELECT coalesce(sum(amount - credited_amount - paid_amount), 0)::numeric(14,2)
        FROM supplier_invoices
        WHERE facility_id = ${facilityId}::uuid
          AND amount - credited_amount - paid_amount > 0) AS unpaid_invoice_amount,
      (SELECT coalesce(sum(sb.quantity * ib.unit_cost), 0)::numeric(14,2)
        FROM stock_balances sb
        JOIN item_batches ib ON ib.id = sb.batch_id
        WHERE sb.facility_id = ${facilityId}::uuid AND sb.quantity > 0) AS stock_value,
      (SELECT count(*)::int
        FROM reorder_levels rl
        WHERE rl.facility_id = ${facilityId}::uuid
          AND rl.active = true
          AND coalesce((
            SELECT sum(sb.quantity)
            FROM stock_balances sb
            WHERE sb.facility_id = rl.facility_id
              AND sb.item_id = rl.item_id
              AND sb.store_id = rl.store_id
          ), 0) < rl.minimum_quantity) AS reorder_alerts
  `);
  const row = (result as { rows?: Array<Record<string, unknown>> }).rows?.[0] ?? {};
  return {
    pendingRequisitions: Number(row.pending_requisitions ?? 0),
    openPurchaseOrders: Number(row.open_purchase_orders ?? 0),
    unpaidInvoiceCount: Number(row.unpaid_invoice_count ?? 0),
    unpaidInvoiceAmount: String(row.unpaid_invoice_amount ?? "0.00"),
    stockValue: String(row.stock_value ?? "0.00"),
    reorderAlerts: Number(row.reorder_alerts ?? 0),
  };
}

/* ------------------------------------------------------------------ */
/* Lists                                                               */
/* ------------------------------------------------------------------ */

export interface SupplierRow {
  id: string;
  code: string;
  name: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  paymentTermsDays: number;
  active: boolean;
}

export async function listSuppliers(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<SupplierRow[]> {
  return database
    .select({
      id: suppliers.id,
      code: suppliers.code,
      name: suppliers.name,
      contactName: suppliers.contactName,
      phone: suppliers.phone,
      email: suppliers.email,
      paymentTermsDays: suppliers.paymentTermsDays,
      active: suppliers.active,
    })
    .from(suppliers)
    .where(eq(suppliers.facilityId, facilityId))
    .orderBy(suppliers.name);
}

export interface ProcurementItemRow {
  id: string;
  code: string;
  name: string;
  unit: string;
}

export async function listProcurementItems(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<ProcurementItemRow[]> {
  return database
    .select({ id: items.id, code: items.code, name: items.name, unit: items.unit })
    .from(items)
    .where(eq(items.facilityId, facilityId))
    .orderBy(items.name);
}

export interface ProcurementStoreRow {
  id: string;
  name: string;
  kind: string;
}

export async function listProcurementStores(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<ProcurementStoreRow[]> {
  return database
    .select({ id: stores.id, name: stores.name, kind: stores.kind })
    .from(stores)
    .where(eq(stores.facilityId, facilityId))
    .orderBy(stores.name);
}

export interface RequisitionRow {
  id: string;
  requisitionNo: string;
  department: string;
  justification: string;
  status: string;
  totalAmount: string;
  requestedBy: string;
  approvedBy: string | null;
  approvedAt: Date | null;
  createdAt: Date;
}

export async function listRequisitions(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<RequisitionRow[]> {
  return database
    .select({
      id: purchaseRequisitions.id,
      requisitionNo: purchaseRequisitions.requisitionNo,
      department: purchaseRequisitions.department,
      justification: purchaseRequisitions.justification,
      status: purchaseRequisitions.status,
      totalAmount: purchaseRequisitions.totalAmount,
      requestedBy: purchaseRequisitions.requestedBy,
      approvedBy: purchaseRequisitions.approvedBy,
      approvedAt: purchaseRequisitions.approvedAt,
      createdAt: purchaseRequisitions.createdAt,
    })
    .from(purchaseRequisitions)
    .where(eq(purchaseRequisitions.facilityId, facilityId))
    .orderBy(desc(purchaseRequisitions.createdAt));
}

export async function getRequisition(
  database: ProcurementDatabase,
  facilityId: string,
  requisitionId: string,
) {
  const header = await database
    .select()
    .from(purchaseRequisitions)
    .where(
      and(
        eq(purchaseRequisitions.id, requisitionId),
        eq(purchaseRequisitions.facilityId, facilityId),
      ),
    )
    .limit(1);
  if (!header[0]) return null;
  const lines = await database
    .select({
      id: purchaseRequisitionLines.id,
      itemId: purchaseRequisitionLines.itemId,
      itemName: items.name,
      quantity: purchaseRequisitionLines.quantity,
      unitCost: purchaseRequisitionLines.unitCost,
      lineTotal: purchaseRequisitionLines.lineTotal,
    })
    .from(purchaseRequisitionLines)
    .innerJoin(items, eq(items.id, purchaseRequisitionLines.itemId))
    .where(eq(purchaseRequisitionLines.requisitionId, requisitionId));
  const approvals = await database
    .select({
      id: purchaseRequisitionApprovalsAlias.id,
      decision: purchaseRequisitionApprovalsAlias.decision,
      actorId: purchaseRequisitionApprovalsAlias.actorId,
      reason: purchaseRequisitionApprovalsAlias.reason,
      decidedAt: purchaseRequisitionApprovalsAlias.decidedAt,
    })
    .from(purchaseRequisitionApprovalsAlias)
    .where(eq(purchaseRequisitionApprovalsAlias.requisitionId, requisitionId));
  return { ...header[0], lines, approvals };
}

export interface RfqRow {
  id: string;
  rfqNo: string;
  requisitionId: string;
  status: string;
  closingDate: string | null;
  issuedBy: string;
  createdAt: Date;
}

export async function listRfqs(database: ProcurementDatabase, facilityId: string): Promise<RfqRow[]> {
  return database
    .select({
      id: rfqs.id,
      rfqNo: rfqs.rfqNo,
      requisitionId: rfqs.requisitionId,
      status: rfqs.status,
      closingDate: rfqs.closingDate,
      issuedBy: rfqs.issuedBy,
      createdAt: rfqs.createdAt,
    })
    .from(rfqs)
    .where(eq(rfqs.facilityId, facilityId))
    .orderBy(desc(rfqs.createdAt));
}

export interface QuoteRow {
  id: string;
  rfqId: string;
  supplierId: string;
  supplierName: string;
  quoteNo: string | null;
  status: string;
  totalAmount: string;
  receivedAt: Date;
}

export async function listSupplierQuotes(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<QuoteRow[]> {
  return database
    .select({
      id: supplierQuotes.id,
      rfqId: supplierQuotes.rfqId,
      supplierId: supplierQuotes.supplierId,
      supplierName: suppliers.name,
      quoteNo: supplierQuotes.quoteNo,
      status: supplierQuotes.status,
      totalAmount: supplierQuotes.totalAmount,
      receivedAt: supplierQuotes.receivedAt,
    })
    .from(supplierQuotes)
    .innerJoin(suppliers, eq(suppliers.id, supplierQuotes.supplierId))
    .where(eq(supplierQuotes.facilityId, facilityId))
    .orderBy(desc(supplierQuotes.receivedAt));
}

export async function getRfq(database: ProcurementDatabase, facilityId: string, rfqId: string) {
  const header = await database
    .select()
    .from(rfqs)
    .where(and(eq(rfqs.id, rfqId), eq(rfqs.facilityId, facilityId)))
    .limit(1);
  if (!header[0]) return null;
  const lines = await database
    .select({
      id: rfqLinesAlias.id,
      itemId: rfqLinesAlias.itemId,
      itemName: items.name,
      quantity: rfqLinesAlias.quantity,
    })
    .from(rfqLinesAlias)
    .innerJoin(items, eq(items.id, rfqLinesAlias.itemId))
    .where(eq(rfqLinesAlias.rfqId, rfqId));
  const quotes = await listSupplierQuotes(database, facilityId);
  return { ...header[0], lines, quotes: quotes.filter((quote) => quote.rfqId === rfqId) };
}

export interface PurchaseOrderRow {
  id: string;
  poNo: string;
  supplierId: string;
  supplierName: string;
  status: string;
  totalAmount: string;
  orderedBy: string;
  approvedBy: string | null;
  approvedAt: Date | null;
  expectedDate: string | null;
  createdAt: Date;
}

export async function listPurchaseOrders(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<PurchaseOrderRow[]> {
  return database
    .select({
      id: purchaseOrders.id,
      poNo: purchaseOrders.poNo,
      supplierId: purchaseOrders.supplierId,
      supplierName: suppliers.name,
      status: purchaseOrders.status,
      totalAmount: purchaseOrders.totalAmount,
      orderedBy: purchaseOrders.orderedBy,
      approvedBy: purchaseOrders.approvedBy,
      approvedAt: purchaseOrders.approvedAt,
      expectedDate: purchaseOrders.expectedDate,
      createdAt: purchaseOrders.createdAt,
    })
    .from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .where(eq(purchaseOrders.facilityId, facilityId))
    .orderBy(desc(purchaseOrders.createdAt));
}

export async function getPurchaseOrder(
  database: ProcurementDatabase,
  facilityId: string,
  purchaseOrderId: string,
) {
  const header = await database
    .select()
    .from(purchaseOrders)
    .where(
      and(
        eq(purchaseOrders.id, purchaseOrderId),
        eq(purchaseOrders.facilityId, facilityId),
      ),
    )
    .limit(1);
  if (!header[0]) return null;
  const lines = await database
    .select({
      id: purchaseOrderLines.id,
      itemId: purchaseOrderLines.itemId,
      itemName: items.name,
      quantity: purchaseOrderLines.quantity,
      receivedQuantity: purchaseOrderLines.receivedQuantity,
      unitCost: purchaseOrderLines.unitCost,
      lineTotal: purchaseOrderLines.lineTotal,
    })
    .from(purchaseOrderLines)
    .innerJoin(items, eq(items.id, purchaseOrderLines.itemId))
    .where(eq(purchaseOrderLines.purchaseOrderId, purchaseOrderId));
  return { ...header[0], lines };
}

export interface GoodsReceiptRow {
  id: string;
  grnNo: string;
  purchaseOrderId: string;
  poNo: string;
  storeId: string;
  storeName: string;
  totalAmount: string;
  receivedBy: string;
  receivedAt: Date;
  status: string;
}

export async function listGoodsReceipts(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<GoodsReceiptRow[]> {
  return database
    .select({
      id: goodsReceipts.id,
      grnNo: goodsReceipts.grnNo,
      purchaseOrderId: goodsReceipts.purchaseOrderId,
      poNo: purchaseOrders.poNo,
      storeId: goodsReceipts.storeId,
      storeName: stores.name,
      totalAmount: goodsReceipts.totalAmount,
      receivedBy: goodsReceipts.receivedBy,
      receivedAt: goodsReceipts.receivedAt,
      status: goodsReceipts.status,
    })
    .from(goodsReceipts)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, goodsReceipts.purchaseOrderId))
    .innerJoin(stores, eq(stores.id, goodsReceipts.storeId))
    .where(eq(goodsReceipts.facilityId, facilityId))
    .orderBy(desc(goodsReceipts.receivedAt));
}

export async function getGoodsReceipt(
  database: ProcurementDatabase,
  facilityId: string,
  goodsReceiptId: string,
) {
  const header = await database
    .select()
    .from(goodsReceipts)
    .where(and(eq(goodsReceipts.id, goodsReceiptId), eq(goodsReceipts.facilityId, facilityId)))
    .limit(1);
  if (!header[0]) return null;
  const lines = await database
    .select({
      id: goodsReceiptLines.id,
      purchaseOrderLineId: goodsReceiptLines.purchaseOrderLineId,
      itemId: goodsReceiptLines.itemId,
      itemName: items.name,
      batchNo: itemBatches.batchNo,
      expiryDate: goodsReceiptLines.expiryDate,
      quantity: goodsReceiptLines.quantity,
      unitCost: goodsReceiptLines.unitCost,
      lineTotal: goodsReceiptLines.lineTotal,
    })
    .from(goodsReceiptLines)
    .innerJoin(itemBatches, eq(itemBatches.id, goodsReceiptLines.batchId))
    .innerJoin(items, eq(items.id, goodsReceiptLines.itemId))
    .where(eq(goodsReceiptLines.goodsReceiptId, goodsReceiptId));
  return { ...header[0], lines };
}

export interface SupplierInvoiceRow {
  id: string;
  invoiceNo: string;
  supplierId: string;
  supplierName: string;
  purchaseOrderId: string;
  poNo: string;
  amount: string;
  paidAmount: string;
  status: string;
  invoiceDate: string;
  recordedBy: string;
}

export async function listSupplierInvoices(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<SupplierInvoiceRow[]> {
  return database
    .select({
      id: supplierInvoices.id,
      invoiceNo: supplierInvoices.invoiceNo,
      supplierId: supplierInvoices.supplierId,
      supplierName: suppliers.name,
      purchaseOrderId: supplierInvoices.purchaseOrderId,
      poNo: purchaseOrders.poNo,
      amount: supplierInvoices.amount,
      paidAmount: supplierInvoices.paidAmount,
      status: supplierInvoices.status,
      invoiceDate: supplierInvoices.invoiceDate,
      recordedBy: supplierInvoices.recordedBy,
    })
    .from(supplierInvoices)
    .innerJoin(suppliers, eq(suppliers.id, supplierInvoices.supplierId))
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, supplierInvoices.purchaseOrderId))
    .where(eq(supplierInvoices.facilityId, facilityId))
    .orderBy(desc(supplierInvoices.invoiceDate));
}

export async function getSupplierInvoice(
  database: ProcurementDatabase,
  facilityId: string,
  supplierInvoiceId: string,
) {
  const header = await database
    .select()
    .from(supplierInvoices)
    .where(
      and(
        eq(supplierInvoices.id, supplierInvoiceId),
        eq(supplierInvoices.facilityId, facilityId),
      ),
    )
    .limit(1);
  if (!header[0]) return null;
  const lines = await database
    .select({
      id: supplierInvoiceLines.id,
      goodsReceiptLineId: supplierInvoiceLines.goodsReceiptLineId,
      itemId: supplierInvoiceLines.itemId,
      itemName: items.name,
      quantity: supplierInvoiceLines.quantity,
      unitCost: supplierInvoiceLines.unitCost,
      lineTotal: supplierInvoiceLines.lineTotal,
    })
    .from(supplierInvoiceLines)
    .innerJoin(items, eq(items.id, supplierInvoiceLines.itemId))
    .where(eq(supplierInvoiceLines.invoiceId, supplierInvoiceId));
  const payments = await database
    .select()
    .from(supplierPayments)
    .where(eq(supplierPayments.invoiceId, supplierInvoiceId));
  const returned = await database
    .select({
      goodsReceiptLineId: supplierReturnLines.goodsReceiptLineId,
      quantity: sql<number>`coalesce(sum(${supplierReturnLines.quantity}), 0)::int`.as("quantity"),
    })
    .from(supplierReturnLines)
    .innerJoin(supplierReturns, eq(supplierReturns.id, supplierReturnLines.supplierReturnId))
    .where(
      and(
        eq(supplierReturnLines.facilityId, facilityId),
        eq(supplierReturns.status, "approved"),
        eq(supplierReturns.supplierInvoiceId, supplierInvoiceId),
      ),
    )
    .groupBy(supplierReturnLines.goodsReceiptLineId);
  const returnedByLine = new Map(
    returned.map((row) => [row.goodsReceiptLineId, Number(row.quantity)]),
  );
  return {
    ...header[0],
    lines: lines.map((line) => ({
      ...line,
      returnedQuantity: returnedByLine.get(line.goodsReceiptLineId) ?? 0,
    })),
    payments,
  };
}

export interface SupplierPaymentRow {
  id: string;
  paymentNo: string;
  supplierId: string;
  supplierName: string;
  invoiceId: string;
  invoiceNo: string;
  amount: string;
  paymentDate: string;
  method: string;
  recordedBy: string;
}

export async function listSupplierPayments(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<SupplierPaymentRow[]> {
  return database
    .select({
      id: supplierPayments.id,
      paymentNo: supplierPayments.paymentNo,
      supplierId: supplierPayments.supplierId,
      supplierName: suppliers.name,
      invoiceId: supplierPayments.invoiceId,
      invoiceNo: supplierInvoices.invoiceNo,
      amount: supplierPayments.amount,
      paymentDate: supplierPayments.paymentDate,
      method: supplierPayments.method,
      recordedBy: supplierPayments.recordedBy,
    })
    .from(supplierPayments)
    .innerJoin(suppliers, eq(suppliers.id, supplierPayments.supplierId))
    .innerJoin(supplierInvoices, eq(supplierInvoices.id, supplierPayments.invoiceId))
    .where(eq(supplierPayments.facilityId, facilityId))
    .orderBy(desc(supplierPayments.paymentDate));
}

/* ------------------------------------------------------------------ */
/* Inventory reports                                                   */
/* ------------------------------------------------------------------ */

export interface ReorderRow {
  itemId: string;
  itemName: string;
  itemCode: string;
  storeId: string;
  storeName: string;
  minimumQuantity: number;
  quantityOnHand: number;
  reorderNeeded: boolean;
}

export async function listReorderRows(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<ReorderRow[]> {
  const levels = await database
    .select({
      itemId: reorderLevels.itemId,
      itemName: items.name,
      itemCode: items.code,
      storeId: reorderLevels.storeId,
      storeName: stores.name,
      minimumQuantity: reorderLevels.minimumQuantity,
    })
    .from(reorderLevels)
    .innerJoin(items, eq(items.id, reorderLevels.itemId))
    .innerJoin(stores, eq(stores.id, reorderLevels.storeId))
    .where(and(eq(reorderLevels.facilityId, facilityId), eq(reorderLevels.active, true)))
    .orderBy(items.name);

  const balances = await database
    .select({
      itemId: stockBalances.itemId,
      storeId: stockBalances.storeId,
      quantity: sql<number>`coalesce(sum(${stockBalances.quantity}), 0)::int`.as("quantity"),
    })
    .from(stockBalances)
    .where(eq(stockBalances.facilityId, facilityId))
    .groupBy(stockBalances.itemId, stockBalances.storeId);
  const balanceMap = new Map(
    balances.map((row) => [`${row.itemId}:${row.storeId}`, Number(row.quantity)]),
  );

  return levels.map((level) => {
    const quantityOnHand = balanceMap.get(`${level.itemId}:${level.storeId}`) ?? 0;
    return {
      ...level,
      quantityOnHand,
      reorderNeeded: quantityOnHand < level.minimumQuantity,
    };
  });
}

export interface StockValuationRow {
  itemId: string;
  itemName: string;
  itemCode: string;
  batchId: string | null;
  batchNo: string | null;
  expiryDate: string | null;
  quantity: number;
  unitCost: string;
  value: string;
}

export async function getStockValuation(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<StockValuationRow[]> {
  const rows = await database
    .select({
      itemId: stockBalances.itemId,
      itemName: items.name,
      itemCode: items.code,
      batchId: stockBalances.batchId,
      batchNo: itemBatches.batchNo,
      expiryDate: itemBatches.expiryDate,
      quantity: sql<number>`sum(${stockBalances.quantity})::int`.as("quantity"),
      unitCost: itemBatches.unitCost,
      value: sql<string>`sum(${stockBalances.quantity} * ${itemBatches.unitCost})::numeric(14,2)`.as("value"),
    })
    .from(stockBalances)
    .innerJoin(itemBatches, eq(itemBatches.id, stockBalances.batchId))
    .innerJoin(items, eq(items.id, stockBalances.itemId))
    .where(eq(stockBalances.facilityId, facilityId))
    .groupBy(
      stockBalances.itemId,
      items.name,
      items.code,
      stockBalances.batchId,
      itemBatches.batchNo,
      itemBatches.expiryDate,
      itemBatches.unitCost,
    )
    .having(sql`sum(${stockBalances.quantity}) > 0`)
    .orderBy(items.name);
  return rows.map((row) => ({ ...row, quantity: Number(row.quantity) }));
}

export interface ExpiryRow {
  batchId: string;
  itemName: string;
  batchNo: string;
  expiryDate: string | null;
  quantity: number;
}

export async function getExpiryReport(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<ExpiryRow[]> {
  const rows = await database
    .select({
      batchId: itemBatches.id,
      itemName: items.name,
      batchNo: itemBatches.batchNo,
      expiryDate: itemBatches.expiryDate,
      quantity: sql<number>`coalesce(sum(${stockBalances.quantity}), 0)::int`.as("quantity"),
    })
    .from(itemBatches)
    .innerJoin(items, eq(items.id, itemBatches.itemId))
    .leftJoin(stockBalances, eq(stockBalances.batchId, itemBatches.id))
    .where(eq(itemBatches.facilityId, facilityId))
    .groupBy(itemBatches.id, items.name, itemBatches.batchNo, itemBatches.expiryDate)
    .having(sql`coalesce(sum(${stockBalances.quantity}), 0) > 0`)
    .orderBy(itemBatches.expiryDate);
  return rows.map((row) => ({ ...row, quantity: Number(row.quantity) }));
}

export interface ThreeWayVarianceRow {
  purchaseOrderId: string;
  poNo: string;
  goodsReceiptId: string;
  grnNo: string;
  orderedAmount: string;
  receivedAmount: string;
  invoicedAmount: string;
}

export async function getThreeWayVarianceReport(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<ThreeWayVarianceRow[]> {
  const result = await database.execute(sql`
    SELECT
      po.id AS "purchaseOrderId",
      po.po_no AS "poNo",
      gr.id AS "goodsReceiptId",
      gr.grn_no AS "grnNo",
      po.total_amount AS "orderedAmount",
      gr.total_amount AS "receivedAmount",
      coalesce(sum(si.amount), 0)::numeric(14,2) AS "invoicedAmount"
    FROM purchase_orders po
    JOIN goods_receipts gr ON gr.purchase_order_id = po.id
    LEFT JOIN supplier_invoices si ON si.purchase_order_id = po.id
    WHERE po.facility_id = ${facilityId}::uuid
    GROUP BY po.id, po.po_no, gr.id, gr.grn_no, po.total_amount, gr.total_amount
    ORDER BY po.created_at DESC
  `);
  return (result as unknown as { rows?: ThreeWayVarianceRow[] }).rows ?? [];
}

/* ------------------------------------------------------------------ */
/* Stock takes                                                         */
/* ------------------------------------------------------------------ */

export interface StockTakeRow {
  id: string;
  stockTakeNo: string;
  storeId: string;
  storeName: string;
  status: string;
  description: string | null;
  lineCount: number;
  varianceLines: number;
  netVariance: number;
  createdAt: string;
  approvedAt: string | null;
}

export async function listStockTakes(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<StockTakeRow[]> {
  const result = await database.execute(sql`
    SELECT
      st.id,
      st.stock_take_no AS "stockTakeNo",
      st.store_id AS "storeId",
      s.name AS "storeName",
      st.status,
      st.description,
      st.created_at AS "createdAt",
      st.approved_at AS "approvedAt",
      (SELECT count(*)::int FROM stock_take_lines l WHERE l.stock_take_id = st.id) AS "lineCount",
      (SELECT count(*)::int FROM stock_take_lines l
        WHERE l.stock_take_id = st.id AND coalesce(l.variance_quantity, 0) <> 0) AS "varianceLines",
      (SELECT coalesce(sum(l.variance_quantity), 0)::int FROM stock_take_lines l
        WHERE l.stock_take_id = st.id) AS "netVariance"
    FROM stock_takes st
    JOIN stores s ON s.id = st.store_id
    WHERE st.facility_id = ${facilityId}::uuid
    ORDER BY st.created_at DESC
  `);
  const rows = (result as unknown as { rows?: StockTakeRow[] }).rows ?? [];
  return rows.map((row) => ({
    ...row,
    lineCount: Number(row.lineCount),
    varianceLines: Number(row.varianceLines),
    netVariance: Number(row.netVariance),
  }));
}

export interface StockTakeLineRow {
  id: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  batchId: string;
  batchNo: string;
  expiryDate: string | null;
  systemQuantity: number;
  countedQuantity: number | null;
  varianceQuantity: number | null;
  unitCost: string;
  note: string | null;
}

export interface StockTakeDetail extends StockTakeRow {
  submittedBy: string | null;
  submittedAt: string | null;
  approvedBy: string | null;
  postedAt: string | null;
  cancelledReason: string | null;
  note: string | null;
  lines: StockTakeLineRow[];
}

export async function getStockTake(
  database: ProcurementDatabase,
  facilityId: string,
  stockTakeId: string,
): Promise<StockTakeDetail | null> {
  const rows = await listStockTakes(database, facilityId);
  const header = rows.find((row) => row.id === stockTakeId);
  if (!header) return null;
  const meta = await database.execute(sql`
    SELECT st.submitted_by AS "submittedBy", st.submitted_at AS "submittedAt",
           st.approved_by AS "approvedBy", st.posted_at AS "postedAt",
           st.cancelled_reason AS "cancelledReason", st.note
    FROM stock_takes st
    WHERE st.id = ${stockTakeId}::uuid AND st.facility_id = ${facilityId}::uuid
  `);
  const detail = (meta as unknown as { rows?: Array<Record<string, string | null>> }).rows?.[0] ?? {};
  const lineResult = await database.execute(sql`
    SELECT
      l.id,
      l.item_id AS "itemId",
      i.code AS "itemCode",
      i.name AS "itemName",
      l.batch_id AS "batchId",
      b.batch_no AS "batchNo",
      b.expiry_date AS "expiryDate",
      l.system_quantity AS "systemQuantity",
      l.counted_quantity AS "countedQuantity",
      l.variance_quantity AS "varianceQuantity",
      l.unit_cost AS "unitCost",
      l.note
    FROM stock_take_lines l
    JOIN items i ON i.id = l.item_id
    JOIN item_batches b ON b.id = l.batch_id
    WHERE l.stock_take_id = ${stockTakeId}::uuid
    ORDER BY i.name, b.batch_no
  `);
  const lines = ((lineResult as unknown as { rows?: StockTakeLineRow[] }).rows ?? []).map(
    (line) => ({
      ...line,
      systemQuantity: Number(line.systemQuantity),
      countedQuantity: line.countedQuantity === null ? null : Number(line.countedQuantity),
      varianceQuantity: line.varianceQuantity === null ? null : Number(line.varianceQuantity),
    }),
  );
  return {
    ...header,
    submittedBy: detail.submittedBy ?? null,
    submittedAt: detail.submittedAt ?? null,
    approvedBy: detail.approvedBy ?? null,
    postedAt: detail.postedAt ?? null,
    cancelledReason: detail.cancelledReason ?? null,
    note: detail.note ?? null,
    lines,
  };
}

/* ------------------------------------------------------------------ */
/* Supplier returns                                                    */
/* ------------------------------------------------------------------ */

export interface SupplierReturnRow {
  id: string;
  returnNo: string;
  supplierId: string;
  supplierName: string;
  storeId: string;
  storeName: string;
  supplierInvoiceId: string;
  invoiceNo: string;
  status: string;
  reason: string;
  creditNoteNo: string | null;
  totalAmount: string;
  createdAt: string;
  approvedAt: string | null;
}

export async function listSupplierReturns(
  database: ProcurementDatabase,
  facilityId: string,
): Promise<SupplierReturnRow[]> {
  const result = await database.execute(sql`
    SELECT
      sr.id,
      sr.return_no AS "returnNo",
      sr.supplier_id AS "supplierId",
      sup.name AS "supplierName",
      sr.store_id AS "storeId",
      s.name AS "storeName",
      sr.supplier_invoice_id AS "supplierInvoiceId",
      si.invoice_no AS "invoiceNo",
      sr.status,
      sr.reason,
      sr.credit_note_no AS "creditNoteNo",
      sr.total_amount AS "totalAmount",
      sr.created_at AS "createdAt",
      sr.approved_at AS "approvedAt"
    FROM supplier_returns sr
    JOIN suppliers sup ON sup.id = sr.supplier_id
    JOIN stores s ON s.id = sr.store_id
    JOIN supplier_invoices si ON si.id = sr.supplier_invoice_id
    WHERE sr.facility_id = ${facilityId}::uuid
    ORDER BY sr.created_at DESC
  `);
  return (result as unknown as { rows?: SupplierReturnRow[] }).rows ?? [];
}

export interface SupplierReturnLineRow {
  id: string;
  goodsReceiptLineId: string;
  itemId: string;
  itemName: string;
  batchId: string | null;
  batchNo: string | null;
  quantity: number;
  unitCost: string;
  lineTotal: string;
  note: string | null;
}

export interface SupplierReturnDetail extends SupplierReturnRow {
  approvedBy: string | null;
  journalEntryId: string | null;
  cancelledReason: string | null;
  lines: SupplierReturnLineRow[];
}

export async function getSupplierReturn(
  database: ProcurementDatabase,
  facilityId: string,
  supplierReturnId: string,
): Promise<SupplierReturnDetail | null> {
  const rows = await listSupplierReturns(database, facilityId);
  const header = rows.find((row) => row.id === supplierReturnId);
  if (!header) return null;
  const meta = await database
    .select({
      approvedBy: supplierReturns.approvedBy,
      journalEntryId: supplierReturns.journalEntryId,
      cancelledReason: supplierReturns.cancelledReason,
    })
    .from(supplierReturns)
    .where(
      and(eq(supplierReturns.id, supplierReturnId), eq(supplierReturns.facilityId, facilityId)),
    )
    .limit(1);
  const lines = await database
    .select({
      id: supplierReturnLines.id,
      goodsReceiptLineId: supplierReturnLines.goodsReceiptLineId,
      itemId: supplierReturnLines.itemId,
      itemName: items.name,
      batchId: supplierReturnLines.batchId,
      batchNo: itemBatches.batchNo,
      quantity: supplierReturnLines.quantity,
      unitCost: supplierReturnLines.unitCost,
      lineTotal: supplierReturnLines.lineTotal,
      note: supplierReturnLines.note,
    })
    .from(supplierReturnLines)
    .innerJoin(items, eq(items.id, supplierReturnLines.itemId))
    .leftJoin(itemBatches, eq(itemBatches.id, supplierReturnLines.batchId))
    .where(eq(supplierReturnLines.supplierReturnId, supplierReturnId));
  return {
    ...header,
    approvedBy: meta[0]?.approvedBy ?? null,
    journalEntryId: meta[0]?.journalEntryId ?? null,
    cancelledReason: meta[0]?.cancelledReason ?? null,
    lines,
  };
}
