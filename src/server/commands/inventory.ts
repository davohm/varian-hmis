import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { fromCents, toCents } from "@/lib/billing";
import { newId } from "@/lib/uuid";
import { recordAudit } from "@/server/audit";
import { ForbiddenError } from "@/server/auth/guards";
import {
  facilities,
  goodsReceiptLines,
  goodsReceipts,
  itemBatches,
  items,
  stockBalances,
  stockLedger,
  stockTakeLines,
  stockTakes,
  stores,
  supplierInvoiceLines,
  supplierInvoices,
  supplierReturnLines,
  supplierReturns,
} from "@/server/db/schema";
import { publishEvent } from "@/server/events";
import { postJournal } from "@/server/ledger";
import { nextFormattedNumber } from "@/server/numbering";

import { actorSchema, runCommand, type CommandOptions, type CommandTransaction } from "./run";

const baseSchema = {
  facilityId: z.uuid(),
  idempotencyKey: z.uuid(),
  actor: actorSchema,
};

function actorId(values: { actor: { userId?: string | null } }): string {
  if (!values.actor.userId) throw new Error("A signed-in user is required");
  return values.actor.userId;
}

const positiveInt = z.number().int().positive();
const countedQuantity = z.number().int().min(0).max(1_000_000);

function moneyFromCents(cents: number): string {
  return fromCents(cents);
}

async function auditAndEvent(
  tx: CommandTransaction,
  input: {
    facilityId: string;
    userId: string;
    ip?: string | null;
    deviceId?: string | null;
    action: string;
    entity: string;
    entityId: string;
    details: Record<string, unknown>;
    eventType: string;
    event: Record<string, unknown>;
  },
): Promise<void> {
  await recordAudit(tx, {
    facilityId: input.facilityId,
    userId: input.userId,
    action: input.action,
    module: "procurement",
    entity: input.entity,
    entityId: input.entityId,
    details: input.details,
    ip: input.ip,
    deviceId: input.deviceId,
  });
  await publishEvent(tx, {
    type: input.eventType,
    facilityId: input.facilityId,
    ...input.event,
  });
}

async function loadFacility(tx: CommandTransaction, facilityId: string) {
  const rows = await tx
    .select({ id: facilities.id, code: facilities.code })
    .from(facilities)
    .where(eq(facilities.id, facilityId))
    .limit(1);
  const facility = rows[0];
  if (!facility) throw new Error("Facility not found");
  return facility;
}

async function loadStore(tx: CommandTransaction, facilityId: string, storeId: string) {
  const rows = await tx
    .select({ id: stores.id, name: stores.name })
    .from(stores)
    .where(and(eq(stores.id, storeId), eq(stores.facilityId, facilityId)))
    .limit(1);
  const store = rows[0];
  if (!store) throw new Error("Store not found");
  return store;
}

async function loadBalances(
  tx: CommandTransaction,
  facilityId: string,
  storeId: string,
  batchIds: string[],
): Promise<Map<string, number>> {
  if (batchIds.length === 0) return new Map();
  const rows = await tx
    .select({
      batchId: stockLedger.batchId,
      quantity: sql<number>`coalesce(sum(${stockLedger.qtyDelta}), 0)::int`,
    })
    .from(stockLedger)
    .where(
      and(
        eq(stockLedger.facilityId, facilityId),
        eq(stockLedger.storeId, storeId),
        inArray(stockLedger.batchId, batchIds),
      ),
    )
    .groupBy(stockLedger.batchId);
  const balances = new Map<string, number>();
  for (const row of rows) {
    if (row.batchId) balances.set(row.batchId, Number(row.quantity));
  }
  return balances;
}

/**
 * Lock batch rows in a stable order so a concurrent dispense, adjustment or
 * receipt cannot change the balance between the count and the ledger append.
 */
async function lockBatches(
  tx: CommandTransaction,
  facilityId: string,
  batchIds: string[],
): Promise<void> {
  if (batchIds.length === 0) return;
  await tx
    .select({ id: itemBatches.id })
    .from(itemBatches)
    .where(and(eq(itemBatches.facilityId, facilityId), inArray(itemBatches.id, batchIds)))
    .orderBy(asc(itemBatches.id))
    .for("update");
}

/* ------------------------------------------------------------------ */
/* Stock takes                                                         */
/* ------------------------------------------------------------------ */

export const createStockTakeSchema = z.object({
  ...baseSchema,
  storeId: z.uuid(),
  description: z.string().trim().max(500).nullable().optional(),
});

export type CreateStockTakeInput = z.input<typeof createStockTakeSchema>;

export async function createStockTake(
  input: CreateStockTakeInput,
  options: CommandOptions = {},
): Promise<{ stockTakeId: string; stockTakeNo: string; lineCount: number }> {
  const values = createStockTakeSchema.parse(input);
  const userId = actorId(values);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "createStockTake",
    async (tx) => {
      const facility = await loadFacility(tx, values.facilityId);
      const store = await loadStore(tx, values.facilityId, values.storeId);

      const existing = await tx
        .select({ stockTakeNo: stockTakes.stockTakeNo })
        .from(stockTakes)
        .where(
          and(
            eq(stockTakes.facilityId, values.facilityId),
            eq(stockTakes.storeId, store.id),
            inArray(stockTakes.status, ["draft", "submitted"]),
          ),
        )
        .limit(1);
      if (existing[0]) {
        throw new Error(
          `Store ${store.name} already has an open stock take (${existing[0].stockTakeNo})`,
        );
      }

      const balances = await tx
        .select({
          batchId: stockBalances.batchId,
          itemId: stockBalances.itemId,
          quantity: stockBalances.quantity,
          unitCost: itemBatches.unitCost,
        })
        .from(stockBalances)
        .innerJoin(itemBatches, eq(itemBatches.id, stockBalances.batchId))
        .innerJoin(items, eq(items.id, stockBalances.itemId))
        .where(
          and(
            eq(stockBalances.facilityId, values.facilityId),
            eq(stockBalances.storeId, store.id),
            sql`${stockBalances.quantity} > 0`,
          ),
        )
        .orderBy(items.name, itemBatches.batchNo);

      if (balances.length === 0) {
        throw new Error(`Store ${store.name} has no stock on hand to count`);
      }

      const stockTakeId = newId();
      const stockTakeNo = await nextFormattedNumber(tx, facility, "stockTake");
      await tx.insert(stockTakes).values({
        id: stockTakeId,
        facilityId: values.facilityId,
        stockTakeNo,
        storeId: store.id,
        status: "draft",
        description: values.description?.trim() || null,
        createdBy: userId,
      });
      await tx.insert(stockTakeLines).values(
        balances.map((row) => ({
          id: newId(),
          facilityId: values.facilityId,
          stockTakeId,
          itemId: row.itemId,
          batchId: row.batchId!,
          systemQuantity: Number(row.quantity),
          unitCost: row.unitCost,
          createdBy: userId,
        })),
      );

      await auditAndEvent(tx, {
        facilityId: values.facilityId,
        userId,
        ip: values.actor.ip,
        deviceId: values.actor.deviceId,
        action: "procurement.stockTake.create",
        entity: "stock_takes",
        entityId: stockTakeId,
        details: { stockTakeNo, storeId: store.id, lineCount: balances.length },
        eventType: "procurement.stockTake.created",
        event: { stockTakeId, stockTakeNo, storeId: store.id },
      });

      return { stockTakeId, stockTakeNo, lineCount: balances.length };
    },
    options,
  );
}

const stockTakeCountLineSchema = z.object({
  lineId: z.uuid(),
  countedQuantity,
  note: z.string().trim().max(500).nullable().optional(),
});

export const recordStockTakeCountsSchema = z.object({
  ...baseSchema,
  stockTakeId: z.uuid(),
  lines: z.array(stockTakeCountLineSchema).min(1).max(500),
});

export type RecordStockTakeCountsInput = z.input<typeof recordStockTakeCountsSchema>;

export async function recordStockTakeCounts(
  input: RecordStockTakeCountsInput,
  options: CommandOptions = {},
): Promise<{ stockTakeId: string; countedLines: number }> {
  const values = recordStockTakeCountsSchema.parse(input);
  const userId = actorId(values);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "recordStockTakeCounts",
    async (tx) => {
      const rows = await tx
        .select()
        .from(stockTakes)
        .where(
          and(
            eq(stockTakes.id, values.stockTakeId),
            eq(stockTakes.facilityId, values.facilityId),
          ),
        )
        .limit(1)
        .for("update");
      const take = rows[0];
      if (!take) throw new Error("Stock take not found");
      if (take.status !== "draft") {
        throw new Error("Counts can only be recorded on a draft stock take");
      }

      const lineIds = values.lines.map((line) => line.lineId);
      if (new Set(lineIds).size !== lineIds.length) {
        throw new Error("A stock take line can be counted only once");
      }
      const lines = await tx
        .select({ id: stockTakeLines.id })
        .from(stockTakeLines)
        .where(
          and(
            eq(stockTakeLines.stockTakeId, take.id),
            eq(stockTakeLines.facilityId, values.facilityId),
            inArray(stockTakeLines.id, lineIds),
          ),
        );
      if (lines.length !== lineIds.length) {
        throw new Error("One or more stock take lines do not belong to this count");
      }

      for (const line of values.lines) {
        await tx
          .update(stockTakeLines)
          .set({
            countedQuantity: line.countedQuantity,
            note: line.note?.trim() || null,
            updatedAt: new Date(),
            version: sql`${stockTakeLines.version} + 1`,
          })
          .where(eq(stockTakeLines.id, line.lineId));
      }

      await auditAndEvent(tx, {
        facilityId: values.facilityId,
        userId,
        ip: values.actor.ip,
        deviceId: values.actor.deviceId,
        action: "procurement.stockTake.count",
        entity: "stock_takes",
        entityId: take.id,
        details: { stockTakeNo: take.stockTakeNo, countedLines: values.lines.length },
        eventType: "procurement.stockTake.counted",
        event: { stockTakeId: take.id, countedLines: values.lines.length },
      });

      return { stockTakeId: take.id, countedLines: values.lines.length };
    },
    options,
  );
}

export const submitStockTakeSchema = z.object({
  ...baseSchema,
  stockTakeId: z.uuid(),
});

export type SubmitStockTakeInput = z.input<typeof submitStockTakeSchema>;

export async function submitStockTake(
  input: SubmitStockTakeInput,
  options: CommandOptions = {},
): Promise<{ stockTakeId: string; status: "submitted" }> {
  const values = submitStockTakeSchema.parse(input);
  const userId = actorId(values);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "submitStockTake",
    async (tx) => {
      const rows = await tx
        .select()
        .from(stockTakes)
        .where(
          and(
            eq(stockTakes.id, values.stockTakeId),
            eq(stockTakes.facilityId, values.facilityId),
          ),
        )
        .limit(1)
        .for("update");
      const take = rows[0];
      if (!take) throw new Error("Stock take not found");
      if (take.status !== "draft") throw new Error("Only a draft stock take can be submitted");

      const uncounted = await tx
        .select({ id: stockTakeLines.id })
        .from(stockTakeLines)
        .where(
          and(
            eq(stockTakeLines.stockTakeId, take.id),
            sql`${stockTakeLines.countedQuantity} is null`,
          ),
        );
      if (uncounted.length > 0) {
        throw new Error(
          `${uncounted.length} stock take line(s) still need a counted quantity`,
        );
      }

      await tx
        .update(stockTakes)
        .set({
          status: "submitted",
          submittedBy: userId,
          submittedAt: new Date(),
          updatedAt: new Date(),
          version: sql`${stockTakes.version} + 1`,
        })
        .where(eq(stockTakes.id, take.id));

      await auditAndEvent(tx, {
        facilityId: values.facilityId,
        userId,
        ip: values.actor.ip,
        deviceId: values.actor.deviceId,
        action: "procurement.stockTake.submit",
        entity: "stock_takes",
        entityId: take.id,
        details: { stockTakeNo: take.stockTakeNo },
        eventType: "procurement.stockTake.submitted",
        event: { stockTakeId: take.id },
      });

      return { stockTakeId: take.id, status: "submitted" as const };
    },
    options,
  );
}

export const approveStockTakeSchema = z.object({
  ...baseSchema,
  stockTakeId: z.uuid(),
  note: z.string().trim().max(1_000).nullable().optional(),
});

export type ApproveStockTakeInput = z.input<typeof approveStockTakeSchema>;

export async function approveStockTake(
  input: ApproveStockTakeInput,
  options: CommandOptions = {},
): Promise<{
  stockTakeId: string;
  status: "approved";
  adjustedLines: number;
  netVariance: number;
}> {
  const values = approveStockTakeSchema.parse(input);
  const userId = actorId(values);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "approveStockTake",
    async (tx) => {
      const rows = await tx
        .select()
        .from(stockTakes)
        .where(
          and(
            eq(stockTakes.id, values.stockTakeId),
            eq(stockTakes.facilityId, values.facilityId),
          ),
        )
        .limit(1)
        .for("update");
      const take = rows[0];
      if (!take) throw new Error("Stock take not found");
      if (take.status !== "submitted") {
        throw new Error("Only a submitted stock take can be approved");
      }
      if (take.createdBy === userId || take.submittedBy === userId) {
        throw new ForbiddenError("The same user cannot approve a stock take they counted");
      }

      const lines = await tx
        .select()
        .from(stockTakeLines)
        .where(eq(stockTakeLines.stockTakeId, take.id))
        .orderBy(asc(stockTakeLines.batchId));
      if (lines.length === 0) throw new Error("The stock take has no lines");
      await lockBatches(
        tx,
        values.facilityId,
        lines.map((line) => line.batchId),
      );
      const balances = await loadBalances(
        tx,
        values.facilityId,
        take.storeId,
        lines.map((line) => line.batchId),
      );

      let adjustedLines = 0;
      let netVariance = 0;
      for (const line of lines) {
        const counted = line.countedQuantity;
        if (counted === null) throw new Error("Every line must be counted before approval");
        const current = balances.get(line.batchId) ?? 0;
        // The count is the physical truth: post whatever brings the ledger to it,
        // even if stock moved after the sheet was opened.
        const delta = counted - current;
        const variance = counted - line.systemQuantity;
        netVariance += variance;
        await tx
          .update(stockTakeLines)
          .set({
            varianceQuantity: variance,
            updatedAt: new Date(),
            version: sql`${stockTakeLines.version} + 1`,
          })
          .where(eq(stockTakeLines.id, line.id));
        if (delta === 0) continue;
        await tx.insert(stockLedger).values({
          id: newId(),
          facilityId: values.facilityId,
          storeId: take.storeId,
          itemId: line.itemId,
          batchId: line.batchId,
          qtyDelta: delta,
          reason: "stock_take",
          refType: "stock_take",
          refId: line.id,
          note: values.note?.trim() || `Stock take ${take.stockTakeNo}`,
          createdBy: userId,
        });
        adjustedLines += 1;
      }

      await tx
        .update(stockTakes)
        .set({
          status: "approved",
          approvedBy: userId,
          approvedAt: new Date(),
          postedAt: new Date(),
          note: values.note?.trim() || take.note,
          updatedAt: new Date(),
          version: sql`${stockTakes.version} + 1`,
        })
        .where(eq(stockTakes.id, take.id));

      await auditAndEvent(tx, {
        facilityId: values.facilityId,
        userId,
        ip: values.actor.ip,
        deviceId: values.actor.deviceId,
        action: "procurement.stockTake.approve",
        entity: "stock_takes",
        entityId: take.id,
        details: {
          stockTakeNo: take.stockTakeNo,
          storeId: take.storeId,
          lineCount: lines.length,
          adjustedLines,
          netVariance,
        },
        eventType: "procurement.stockTake.approved",
        event: { stockTakeId: take.id, adjustedLines, netVariance },
      });

      return { stockTakeId: take.id, status: "approved" as const, adjustedLines, netVariance };
    },
    options,
  );
}

export const cancelStockTakeSchema = z.object({
  ...baseSchema,
  stockTakeId: z.uuid(),
  reason: z.string().trim().min(3).max(500),
});

export type CancelStockTakeInput = z.input<typeof cancelStockTakeSchema>;

export async function cancelStockTake(
  input: CancelStockTakeInput,
  options: CommandOptions = {},
): Promise<{ stockTakeId: string; status: "cancelled" }> {
  const values = cancelStockTakeSchema.parse(input);
  const userId = actorId(values);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "cancelStockTake",
    async (tx) => {
      const rows = await tx
        .select()
        .from(stockTakes)
        .where(
          and(
            eq(stockTakes.id, values.stockTakeId),
            eq(stockTakes.facilityId, values.facilityId),
          ),
        )
        .limit(1)
        .for("update");
      const take = rows[0];
      if (!take) throw new Error("Stock take not found");
      if (take.status !== "draft" && take.status !== "submitted") {
        throw new Error("An approved stock take cannot be cancelled");
      }

      await tx
        .update(stockTakes)
        .set({
          status: "cancelled",
          cancelledReason: values.reason.trim(),
          updatedAt: new Date(),
          version: sql`${stockTakes.version} + 1`,
        })
        .where(eq(stockTakes.id, take.id));

      await auditAndEvent(tx, {
        facilityId: values.facilityId,
        userId,
        ip: values.actor.ip,
        deviceId: values.actor.deviceId,
        action: "procurement.stockTake.cancel",
        entity: "stock_takes",
        entityId: take.id,
        details: { stockTakeNo: take.stockTakeNo, reason: values.reason.trim() },
        eventType: "procurement.stockTake.cancelled",
        event: { stockTakeId: take.id, reason: values.reason.trim() },
      });

      return { stockTakeId: take.id, status: "cancelled" as const };
    },
    options,
  );
}

/* ------------------------------------------------------------------ */
/* Supplier returns                                                    */
/* ------------------------------------------------------------------ */

const supplierReturnLineSchema = z.object({
  goodsReceiptLineId: z.uuid(),
  quantity: positiveInt,
  note: z.string().trim().max(500).nullable().optional(),
});

export const createSupplierReturnSchema = z.object({
  ...baseSchema,
  supplierInvoiceId: z.uuid(),
  reason: z.string().trim().min(3).max(500),
  creditNoteNo: z.string().trim().max(64).nullable().optional(),
  lines: z.array(supplierReturnLineSchema).min(1).max(100),
});

export type CreateSupplierReturnInput = z.input<typeof createSupplierReturnSchema>;

export async function createSupplierReturn(
  input: CreateSupplierReturnInput,
  options: CommandOptions = {},
): Promise<{ supplierReturnId: string; returnNo: string; total: string }> {
  const values = createSupplierReturnSchema.parse(input);
  const userId = actorId(values);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "createSupplierReturn",
    async (tx) => {
      const facility = await loadFacility(tx, values.facilityId);
      const invoiceRows = await tx
        .select()
        .from(supplierInvoices)
        .where(
          and(
            eq(supplierInvoices.id, values.supplierInvoiceId),
            eq(supplierInvoices.facilityId, values.facilityId),
          ),
        )
        .limit(1);
      const invoice = invoiceRows[0];
      if (!invoice) throw new Error("Supplier invoice not found");

      const receiptRows = await tx
        .select()
        .from(goodsReceipts)
        .where(
          and(
            eq(goodsReceipts.id, invoice.goodsReceiptId),
            eq(goodsReceipts.facilityId, values.facilityId),
          ),
        )
        .limit(1);
      const receipt = receiptRows[0];
      if (!receipt) throw new Error("The goods receipt for this invoice was not found");
      // Returns always leave the store that received the goods.
      await loadStore(tx, values.facilityId, receipt.storeId);

      const invoiceLineRows = await tx
        .select()
        .from(supplierInvoiceLines)
        .where(eq(supplierInvoiceLines.invoiceId, invoice.id));
      const invoiceLineByReceiptLine = new Map(
        invoiceLineRows.map((line) => [line.goodsReceiptLineId, line]),
      );
      const receiptLineRows = await tx
        .select()
        .from(goodsReceiptLines)
        .where(eq(goodsReceiptLines.goodsReceiptId, receipt.id));
      const receiptLineById = new Map(receiptLineRows.map((line) => [line.id, line]));

      const lineIds = values.lines.map((line) => line.goodsReceiptLineId);
      if (new Set(lineIds).size !== lineIds.length) {
        throw new Error("A received line can be returned only once per document");
      }
      const alreadyReturned = await tx
        .select({
          goodsReceiptLineId: supplierReturnLines.goodsReceiptLineId,
          quantity: sql<number>`coalesce(sum(${supplierReturnLines.quantity}), 0)::int`,
        })
        .from(supplierReturnLines)
        .innerJoin(supplierReturns, eq(supplierReturns.id, supplierReturnLines.supplierReturnId))
        .where(
          and(
            eq(supplierReturnLines.facilityId, values.facilityId),
            eq(supplierReturns.status, "approved"),
            inArray(supplierReturnLines.goodsReceiptLineId, lineIds),
          ),
        )
        .groupBy(supplierReturnLines.goodsReceiptLineId);
      const returnedByLine = new Map(
        alreadyReturned.map((row) => [row.goodsReceiptLineId, Number(row.quantity)]),
      );

      const prepared = values.lines.map((line) => {
        const receiptLine = receiptLineById.get(line.goodsReceiptLineId);
        if (!receiptLine || receiptLine.facilityId !== values.facilityId) {
          throw new Error("Goods receipt line not found for this invoice");
        }
        const invoiceLine = invoiceLineByReceiptLine.get(receiptLine.id);
        if (!invoiceLine) {
          throw new Error("The returned line is not part of this supplier invoice");
        }
        const returnable = invoiceLine.quantity - (returnedByLine.get(receiptLine.id) ?? 0);
        if (line.quantity > returnable) {
          throw new Error(
            `Only ${Math.max(returnable, 0)} unit(s) of ${receiptLine.itemId} can still be returned`,
          );
        }
        return {
          receiptLine,
          invoiceLine,
          quantity: line.quantity,
          note: line.note?.trim() || null,
        };
      });
      const totalCents = prepared.reduce(
        (sum, line) => sum + toCents(line.invoiceLine.unitCost) * line.quantity,
        0,
      );

      const supplierReturnId = newId();
      const returnNo = await nextFormattedNumber(tx, facility, "supplierReturn");
      await tx.insert(supplierReturns).values({
        id: supplierReturnId,
        facilityId: values.facilityId,
        returnNo,
        supplierId: invoice.supplierId,
        storeId: receipt.storeId,
        supplierInvoiceId: invoice.id,
        goodsReceiptId: receipt.id,
        status: "draft",
        reason: values.reason.trim(),
        creditNoteNo: values.creditNoteNo?.trim() || null,
        totalAmount: moneyFromCents(totalCents),
        createdBy: userId,
      });
      await tx.insert(supplierReturnLines).values(
        prepared.map((line) => ({
          id: newId(),
          facilityId: values.facilityId,
          supplierReturnId,
          goodsReceiptLineId: line.receiptLine.id,
          itemId: line.receiptLine.itemId,
          batchId: line.receiptLine.batchId,
          quantity: line.quantity,
          unitCost: line.invoiceLine.unitCost,
          lineTotal: moneyFromCents(toCents(line.invoiceLine.unitCost) * line.quantity),
          note: line.note,
          createdBy: userId,
        })),
      );

      await auditAndEvent(tx, {
        facilityId: values.facilityId,
        userId,
        ip: values.actor.ip,
        deviceId: values.actor.deviceId,
        action: "procurement.supplierReturn.create",
        entity: "supplier_returns",
        entityId: supplierReturnId,
        details: {
          returnNo,
          invoiceNo: invoice.invoiceNo,
          total: moneyFromCents(totalCents),
          lineCount: prepared.length,
        },
        eventType: "procurement.supplierReturn.created",
        event: { supplierReturnId, returnNo, supplierInvoiceId: invoice.id },
      });

      return { supplierReturnId, returnNo, total: moneyFromCents(totalCents) };
    },
    options,
  );
}

export const approveSupplierReturnSchema = z.object({
  ...baseSchema,
  supplierReturnId: z.uuid(),
  creditNoteNo: z.string().trim().max(64).nullable().optional(),
});

export type ApproveSupplierReturnInput = z.input<typeof approveSupplierReturnSchema>;

export async function approveSupplierReturn(
  input: ApproveSupplierReturnInput,
  options: CommandOptions = {},
): Promise<{ supplierReturnId: string; status: "approved"; journalEntryId: string }> {
  const values = approveSupplierReturnSchema.parse(input);
  const userId = actorId(values);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "approveSupplierReturn",
    async (tx) => {
      const rows = await tx
        .select()
        .from(supplierReturns)
        .where(
          and(
            eq(supplierReturns.id, values.supplierReturnId),
            eq(supplierReturns.facilityId, values.facilityId),
          ),
        )
        .limit(1)
        .for("update");
      const supplierReturn = rows[0];
      if (!supplierReturn) throw new Error("Supplier return not found");
      if (supplierReturn.status !== "draft") {
        throw new Error("Only a draft supplier return can be approved");
      }
      if (supplierReturn.createdBy === userId) {
        throw new ForbiddenError("The same user cannot approve a return they prepared");
      }

      const invoiceRows = await tx
        .select()
        .from(supplierInvoices)
        .where(
          and(
            eq(supplierInvoices.id, supplierReturn.supplierInvoiceId),
            eq(supplierInvoices.facilityId, values.facilityId),
          ),
        )
        .limit(1)
        .for("update");
      const invoice = invoiceRows[0];
      if (!invoice) throw new Error("Supplier invoice not found");

      const totalCents = toCents(supplierReturn.totalAmount);
      const outstandingCents =
        toCents(invoice.amount) - toCents(invoice.creditedAmount) - toCents(invoice.paidAmount);
      if (totalCents > outstandingCents) {
        throw new Error(
          `The return (${supplierReturn.totalAmount}) exceeds the invoice's uncredited balance (${moneyFromCents(
            outstandingCents,
          )})`,
        );
      }

      const lines = await tx
        .select()
        .from(supplierReturnLines)
        .where(eq(supplierReturnLines.supplierReturnId, supplierReturn.id))
        .orderBy(asc(supplierReturnLines.batchId));
      if (lines.length === 0) throw new Error("The supplier return has no lines");

      const batchIds = lines
        .map((line) => line.batchId)
        .filter((batchId): batchId is string => Boolean(batchId));
      await lockBatches(tx, values.facilityId, batchIds);
      const balances = await loadBalances(tx, values.facilityId, supplierReturn.storeId, batchIds);
      for (const line of lines) {
        if (!line.batchId) {
          throw new Error("A returned line has no batch and cannot be taken out of stock");
        }
        const onHand = balances.get(line.batchId) ?? 0;
        if (line.quantity > onHand) {
          throw new Error(
            `Cannot return ${line.quantity} unit(s): only ${onHand} remain in stock`,
          );
        }
      }

      const journal = await postJournal(tx, {
        facilityId: values.facilityId,
        entryDate: new Date().toISOString().slice(0, 10),
        description: `Supplier return ${supplierReturn.returnNo} against ${invoice.invoiceNo}`,
        lines: [
          {
            systemRole: "accounts_payable",
            debit: supplierReturn.totalAmount,
            description: `Credit for returned goods (${invoice.invoiceNo})`,
          },
          {
            systemRole: "inventory",
            credit: supplierReturn.totalAmount,
            description: `Goods returned outwards (${supplierReturn.returnNo})`,
          },
        ],
        sourceType: "supplier_return",
        sourceId: supplierReturn.id,
        userId,
        ip: values.actor.ip,
        deviceId: values.actor.deviceId,
      });

      for (const line of lines) {
        await tx.insert(stockLedger).values({
          id: newId(),
          facilityId: values.facilityId,
          storeId: supplierReturn.storeId,
          itemId: line.itemId,
          batchId: line.batchId,
          qtyDelta: -line.quantity,
          reason: "purchase_return",
          refType: "supplier_return",
          refId: line.id,
          note: `Return ${supplierReturn.returnNo}`,
          createdBy: userId,
        });
      }

      await tx
        .update(supplierInvoices)
        .set({
          creditedAmount: moneyFromCents(toCents(invoice.creditedAmount) + totalCents),
          updatedAt: new Date(),
          version: sql`${supplierInvoices.version} + 1`,
        })
        .where(eq(supplierInvoices.id, invoice.id));

      const creditNoteNo = values.creditNoteNo?.trim() || supplierReturn.creditNoteNo;
      await tx
        .update(supplierReturns)
        .set({
          status: "approved",
          approvedBy: userId,
          approvedAt: new Date(),
          creditNoteNo,
          journalEntryId: journal.entryId,
          updatedAt: new Date(),
          version: sql`${supplierReturns.version} + 1`,
        })
        .where(eq(supplierReturns.id, supplierReturn.id));

      await auditAndEvent(tx, {
        facilityId: values.facilityId,
        userId,
        ip: values.actor.ip,
        deviceId: values.actor.deviceId,
        action: "procurement.supplierReturn.approve",
        entity: "supplier_returns",
        entityId: supplierReturn.id,
        details: {
          returnNo: supplierReturn.returnNo,
          invoiceNo: invoice.invoiceNo,
          total: supplierReturn.totalAmount,
          journalEntryNo: journal.entryNo,
          creditNoteNo,
        },
        eventType: "procurement.supplierReturn.approved",
        event: {
          supplierReturnId: supplierReturn.id,
          journalEntryId: journal.entryId,
          total: supplierReturn.totalAmount,
        },
      });

      return {
        supplierReturnId: supplierReturn.id,
        status: "approved" as const,
        journalEntryId: journal.entryId,
      };
    },
    options,
  );
}

export const cancelSupplierReturnSchema = z.object({
  ...baseSchema,
  supplierReturnId: z.uuid(),
  reason: z.string().trim().min(3).max(500),
});

export type CancelSupplierReturnInput = z.input<typeof cancelSupplierReturnSchema>;

export async function cancelSupplierReturn(
  input: CancelSupplierReturnInput,
  options: CommandOptions = {},
): Promise<{ supplierReturnId: string; status: "cancelled" }> {
  const values = cancelSupplierReturnSchema.parse(input);
  const userId = actorId(values);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "cancelSupplierReturn",
    async (tx) => {
      const rows = await tx
        .select()
        .from(supplierReturns)
        .where(
          and(
            eq(supplierReturns.id, values.supplierReturnId),
            eq(supplierReturns.facilityId, values.facilityId),
          ),
        )
        .limit(1)
        .for("update");
      const supplierReturn = rows[0];
      if (!supplierReturn) throw new Error("Supplier return not found");
      if (supplierReturn.status !== "draft") {
        throw new Error("Only a draft supplier return can be cancelled");
      }

      await tx
        .update(supplierReturns)
        .set({
          status: "cancelled",
          cancelledReason: values.reason.trim(),
          updatedAt: new Date(),
          version: sql`${supplierReturns.version} + 1`,
        })
        .where(eq(supplierReturns.id, supplierReturn.id));

      await auditAndEvent(tx, {
        facilityId: values.facilityId,
        userId,
        ip: values.actor.ip,
        deviceId: values.actor.deviceId,
        action: "procurement.supplierReturn.cancel",
        entity: "supplier_returns",
        entityId: supplierReturn.id,
        details: { returnNo: supplierReturn.returnNo, reason: values.reason.trim() },
        eventType: "procurement.supplierReturn.cancelled",
        event: { supplierReturnId: supplierReturn.id },
      });

      return { supplierReturnId: supplierReturn.id, status: "cancelled" as const };
    },
    options,
  );
}
