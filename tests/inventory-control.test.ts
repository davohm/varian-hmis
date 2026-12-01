import { and, eq, inArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { assertBalancedJournal, DEFAULT_CHART_OF_ACCOUNTS } from "../src/lib/finance";
import { newId, newIdempotencyKey } from "../src/lib/uuid";
import { createLedgerAccount } from "../src/server/commands/finance";
import {
  approveStockTake,
  approveSupplierReturn,
  cancelStockTake,
  cancelSupplierReturn,
  createStockTake,
  createSupplierReturn,
  recordStockTakeCounts,
  submitStockTake,
} from "../src/server/commands/inventory";
import { adjustStock } from "../src/server/commands/pharmacy";
import {
  auditLog,
  goodsReceiptLines,
  goodsReceipts,
  itemBatches,
  items,
  journalEntries,
  journalLines,
  purchaseOrderLines,
  purchaseOrders,
  stockLedger,
  stores,
  supplierInvoiceLines,
  supplierInvoices,
  supplierReturnLines,
  supplierReturns,
  stockTakeLines,
  stockTakes,
  syncOutbox,
  suppliers,
} from "../src/server/db/schema";
import {
  getProcurementOverview,
  getStockTake,
  getSupplierInvoice,
  getSupplierReturn,
  listStockTakes,
  listSupplierReturns,
} from "../src/server/queries/procurement";

import {
  cleanupTestFacility,
  createTestDatabase,
  insertTestActor,
  insertTestBranch,
  insertTestFacility,
  type TestDatabase,
} from "./helpers";

let ctx: TestDatabase;

beforeAll(() => {
  ctx = createTestDatabase();
});

afterAll(async () => {
  await ctx.pool.end();
});

interface Actor {
  userId: string;
  deviceId: string;
  ip: string;
}

interface InventoryFixture {
  facility: { id: string; code: string };
  storeId: string;
  itemA: { id: string; code: string; name: string };
  itemB: { id: string; code: string; name: string };
  batchA: string;
  batchB: string;
  supplierId: string;
  suffix: string;
  actors: {
    counter: Actor;
    approver: Actor;
    preparer: Actor;
    admin: Actor;
  };
  stockIn: (batchId: string, quantity: number) => Promise<void>;
  balance: (batchId: string) => Promise<number>;
  createInvoice: (input: {
    label: string;
    quantity?: number;
    unitCost?: string;
    stockQuantity?: number;
  }) => Promise<{
    invoiceId: string;
    receiptLineId: string;
    batchId: string;
  }>;
}

function actorOf(userId: string, label: string): Actor {
  return { userId, deviceId: `inventory-${label}`, ip: "127.0.0.1" };
}

async function insertActor(label: string): Promise<Actor> {
  return actorOf(await insertTestActor(ctx.db), label);
}

/** Drizzle wraps driver errors, so walk the cause chain for the database message. */
async function expectDatabaseError(promise: PromiseLike<unknown>, pattern: RegExp) {
  try {
    await promise;
  } catch (error) {
    const messages: string[] = [];
    let current: unknown = error;
    while (current instanceof Error) {
      messages.push(current.message);
      current = current.cause;
    }
    expect(messages.join(" | ")).toMatch(pattern);
    return;
  }
  throw new Error(`Expected the database to reject this query (${pattern})`);
}

async function withInventoryFacility<T>(
  run: (fixture: InventoryFixture) => Promise<T>,
): Promise<T> {
  const facility = await insertTestFacility(ctx.db);
  const branchId = await insertTestBranch(ctx.db, facility.id);
  const suffix = randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();

  const storeId = newId();
  await ctx.db.insert(stores).values({
    id: storeId,
    facilityId: facility.id,
    branchId,
    name: "Main Store",
    kind: "main",
    createdBy: "vitest",
  });

  const itemA = {
    id: newId(),
    code: `TKA${suffix}`,
    name: `Counted Item A ${suffix}`,
  };
  const itemB = {
    id: newId(),
    code: `TKB${suffix}`,
    name: `Counted Item B ${suffix}`,
  };
  await ctx.db.insert(items).values([
    {
      id: itemA.id,
      facilityId: facility.id,
      code: itemA.code,
      name: itemA.name,
      kind: "consumable",
      unit: "unit",
      createdBy: "vitest",
    },
    {
      id: itemB.id,
      facilityId: facility.id,
      code: itemB.code,
      name: itemB.name,
      kind: "consumable",
      unit: "unit",
      createdBy: "vitest",
    },
  ]);

  const batchA = newId();
  const batchB = newId();
  await ctx.db.insert(itemBatches).values([
    {
      id: batchA,
      facilityId: facility.id,
      itemId: itemA.id,
      batchNo: `BA-${suffix}`,
      unitCost: "12.00",
      createdBy: "vitest",
    },
    {
      id: batchB,
      facilityId: facility.id,
      itemId: itemB.id,
      batchNo: `BB-${suffix}`,
      unitCost: "5.00",
      createdBy: "vitest",
    },
  ]);

  const actors = {
    counter: await insertActor("counter"),
    approver: await insertActor("approver"),
    preparer: await insertActor("preparer"),
    admin: await insertActor("admin"),
  };

  for (const account of DEFAULT_CHART_OF_ACCOUNTS) {
    await createLedgerAccount(
      {
        facilityId: facility.id,
        idempotencyKey: newIdempotencyKey(),
        actor: actors.admin,
        code: account.code,
        name: account.name,
        type: account.type,
        systemRole: account.systemRole,
      },
      { database: ctx.db },
    );
  }

  const supplierId = newId();
  await ctx.db.insert(suppliers).values({
    id: supplierId,
    facilityId: facility.id,
    code: `SUP${suffix}`,
    name: `Return Supplier ${suffix}`,
    createdBy: "vitest",
  });

  let invoiceCounter = 0;

  async function stockIn(batchId: string, quantity: number) {
    await adjustStock(
      {
        facilityId: facility.id,
        idempotencyKey: newIdempotencyKey(),
        actor: actors.admin,
        storeId,
        batchId,
        qtyDelta: quantity,
        note: "Opening stock for inventory-control test",
      },
      { database: ctx.db },
    );
  }

  async function balance(batchId: string) {
    const rows = await ctx.db
      .select({ quantity: sql<number>`coalesce(sum(${stockLedger.qtyDelta}), 0)::int` })
      .from(stockLedger)
      .where(and(eq(stockLedger.facilityId, facility.id), eq(stockLedger.batchId, batchId)));
    return Number(rows[0]?.quantity ?? 0);
  }

  async function createInvoice(input: {
    label: string;
    quantity?: number;
    unitCost?: string;
    stockQuantity?: number;
  }) {
    invoiceCounter += 1;
    const quantity = input.quantity ?? 10;
    const unitCost = input.unitCost ?? "10.00";
    const total = (Number(unitCost) * quantity).toFixed(2);
    const label = `${input.label}-${invoiceCounter}`;

    const purchaseOrderId = newId();
    await ctx.db.insert(purchaseOrders).values({
      id: purchaseOrderId,
      facilityId: facility.id,
      poNo: `PO-${suffix}-${label}`,
      supplierId,
      status: "invoiced",
      totalAmount: total,
      orderedBy: actors.admin.userId,
      createdBy: "vitest",
    });
    const purchaseOrderLineId = newId();
    await ctx.db.insert(purchaseOrderLines).values({
      id: purchaseOrderLineId,
      facilityId: facility.id,
      purchaseOrderId,
      itemId: itemA.id,
      quantity,
      unitCost,
      lineTotal: total,
      receivedQuantity: quantity,
      createdBy: "vitest",
    });
    const goodsReceiptId = newId();
    await ctx.db.insert(goodsReceipts).values({
      id: goodsReceiptId,
      facilityId: facility.id,
      grnNo: `GRN-${suffix}-${label}`,
      purchaseOrderId,
      storeId,
      status: "invoiced",
      totalAmount: total,
      receivedBy: actors.admin.userId,
      createdBy: "vitest",
    });
    const receiptLineId = newId();
    await ctx.db.insert(goodsReceiptLines).values({
      id: receiptLineId,
      facilityId: facility.id,
      goodsReceiptId,
      purchaseOrderLineId,
      itemId: itemA.id,
      batchId: batchA,
      quantity,
      unitCost,
      lineTotal: total,
      createdBy: "vitest",
    });
    const invoiceId = newId();
    await ctx.db.insert(supplierInvoices).values({
      id: invoiceId,
      facilityId: facility.id,
      invoiceNo: `SINV-${suffix}-${label}`,
      supplierId,
      purchaseOrderId,
      goodsReceiptId,
      status: "posted",
      invoiceDate: "2026-11-01",
      amount: total,
      recordedBy: actors.admin.userId,
      createdBy: "vitest",
    });
    await ctx.db.insert(supplierInvoiceLines).values({
      id: newId(),
      facilityId: facility.id,
      invoiceId,
      goodsReceiptLineId: receiptLineId,
      itemId: itemA.id,
      quantity,
      unitCost,
      lineTotal: total,
      createdBy: "vitest",
    });
    await stockIn(batchA, input.stockQuantity ?? quantity);
    return { invoiceId, receiptLineId, batchId: batchA };
  }

  try {
    return await run({
      facility,
      storeId,
      itemA,
      itemB,
      batchA,
      batchB,
      supplierId,
      suffix,
      actors,
      stockIn,
      balance,
      createInvoice,
    });
  } finally {
    await cleanupTestFacility(ctx.db, facility.id);
  }
}

describe("stock takes", () => {
  it("snapshots the ledger, posts the counted variance and completes the audit chain", async () => {
    await withInventoryFacility(async (fixture) => {
      const { facility, storeId, batchA, batchB, actors } = fixture;
      await fixture.stockIn(batchA, 8);
      await fixture.stockIn(batchB, 5);

      const created = await createStockTake(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.counter,
          storeId,
          description: "Month-end count",
        },
        { database: ctx.db },
      );
      expect(created.stockTakeNo).toMatch(/^[A-Z0-9-]+-STK-\d{2}-\d{5}$/);
      expect(created.lineCount).toBe(2);

      const replay = await createStockTake(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.counter,
          storeId,
          description: "Month-end count duplicate",
        },
        { database: ctx.db },
      ).catch((error: Error) => error);
      expect(replay).toBeInstanceOf(Error);
      expect(String(replay)).toMatch(/already has an open stock take/i);

      const opened = await getStockTake(ctx.db, facility.id, created.stockTakeId);
      expect(opened?.status).toBe("draft");
      expect(opened?.lines.map((line) => line.systemQuantity).sort()).toEqual([5, 8]);

      const lineA = opened!.lines.find((line) => line.batchId === batchA)!;
      const lineB = opened!.lines.find((line) => line.batchId === batchB)!;

      await expect(
        submitStockTake(
          {
            facilityId: facility.id,
            idempotencyKey: newIdempotencyKey(),
            actor: actors.counter,
            stockTakeId: created.stockTakeId,
          },
          { database: ctx.db },
        ),
      ).rejects.toThrow(/still need a counted quantity/i);

      await recordStockTakeCounts(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.counter,
          stockTakeId: created.stockTakeId,
          lines: [
            { lineId: lineA.id, countedQuantity: 7 },
            { lineId: lineB.id, countedQuantity: 5 },
          ],
        },
        { database: ctx.db },
      );
      await submitStockTake(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.counter,
          stockTakeId: created.stockTakeId,
        },
        { database: ctx.db },
      );

      await expect(
        approveStockTake(
          {
            facilityId: facility.id,
            idempotencyKey: newIdempotencyKey(),
            actor: actors.counter,
            stockTakeId: created.stockTakeId,
          },
          { database: ctx.db },
        ),
      ).rejects.toThrow(/cannot approve a stock take they counted/i);

      const approved = await approveStockTake(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.approver,
          stockTakeId: created.stockTakeId,
        },
        { database: ctx.db },
      );
      expect(approved).toMatchObject({ adjustedLines: 1, netVariance: -1 });
      expect(await fixture.balance(batchA)).toBe(7);
      expect(await fixture.balance(batchB)).toBe(5);

      const varianceRows = await ctx.db
        .select()
        .from(stockLedger)
        .where(
          and(
            eq(stockLedger.facilityId, facility.id),
            eq(stockLedger.reason, "stock_take"),
          ),
        );
      expect(varianceRows).toHaveLength(1);
      expect(varianceRows[0]).toMatchObject({
        batchId: batchA,
        qtyDelta: -1,
        refType: "stock_take",
      });

      const detail = await getStockTake(ctx.db, facility.id, created.stockTakeId);
      expect(detail?.status).toBe("approved");
      expect(detail?.netVariance).toBe(-1);
      expect(detail?.lines.find((line) => line.batchId === batchA)?.varianceQuantity).toBe(-1);

      const auditRows = await ctx.db
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.facilityId, facility.id),
            sql`${auditLog.action} like 'procurement.stockTake.%'`,
          ),
        );
      expect(auditRows).toHaveLength(4);

      const outboxRows = await ctx.db
        .select({ tableName: syncOutbox.tableName })
        .from(syncOutbox)
        .where(
          and(
            eq(syncOutbox.facilityId, facility.id),
            inArray(syncOutbox.tableName, ["stock_takes", "stock_take_lines"]),
          ),
        );
      expect(new Set(outboxRows.map((row) => row.tableName))).toEqual(
        new Set(["stock_takes", "stock_take_lines"]),
      );

      await expectDatabaseError(
        ctx.db.delete(stockTakes).where(eq(stockTakes.id, created.stockTakeId)),
        /stock_takes cannot be hard-deleted/i,
      );
      await expectDatabaseError(
        ctx.db.delete(stockTakeLines).where(eq(stockTakeLines.id, lineA.id)),
        /stock_take_lines cannot be hard-deleted/i,
      );
    });
  });

  it("rejects counts on a submitted sheet and keeps an approved sheet closed", async () => {
    await withInventoryFacility(async (fixture) => {
      const { facility, storeId, batchA, actors } = fixture;
      await fixture.stockIn(batchA, 4);

      const created = await createStockTake(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.counter,
          storeId,
        },
        { database: ctx.db },
      );
      const opened = await getStockTake(ctx.db, facility.id, created.stockTakeId);
      const line = opened!.lines[0];

      await recordStockTakeCounts(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.counter,
          stockTakeId: created.stockTakeId,
          lines: [{ lineId: line.id, countedQuantity: 4 }],
        },
        { database: ctx.db },
      );
      await submitStockTake(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.counter,
          stockTakeId: created.stockTakeId,
        },
        { database: ctx.db },
      );

      await expect(
        recordStockTakeCounts(
          {
            facilityId: facility.id,
            idempotencyKey: newIdempotencyKey(),
            actor: actors.counter,
            stockTakeId: created.stockTakeId,
            lines: [{ lineId: line.id, countedQuantity: 3 }],
          },
          { database: ctx.db },
        ),
      ).rejects.toThrow(/only be recorded on a draft stock take/i);

      await approveStockTake(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.approver,
          stockTakeId: created.stockTakeId,
        },
        { database: ctx.db },
      );

      await expect(
        cancelStockTake(
          {
            facilityId: facility.id,
            idempotencyKey: newIdempotencyKey(),
            actor: actors.approver,
            stockTakeId: created.stockTakeId,
            reason: "Should not be possible",
          },
          { database: ctx.db },
        ),
      ).rejects.toThrow(/approved stock take cannot be cancelled/i);
    });
  });

  it("cancels a draft count and frees the store for a fresh sheet", async () => {
    await withInventoryFacility(async (fixture) => {
      const { facility, storeId, batchA, actors } = fixture;
      await fixture.stockIn(batchA, 3);

      const first = await createStockTake(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.counter,
          storeId,
        },
        { database: ctx.db },
      );
      const cancelled = await cancelStockTake(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.counter,
          stockTakeId: first.stockTakeId,
          reason: "Wrong store selected",
        },
        { database: ctx.db },
      );
      expect(cancelled.status).toBe("cancelled");

      const second = await createStockTake(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.counter,
          storeId,
        },
        { database: ctx.db },
      );
      expect(second.stockTakeId).not.toBe(first.stockTakeId);
      expect((await listStockTakes(ctx.db, facility.id)).length).toBe(2);
    });
  });

  it("refuses to open a count for a store with no stock", async () => {
    await withInventoryFacility(async (fixture) => {
      await expect(
        createStockTake(
          {
            facilityId: fixture.facility.id,
            idempotencyKey: newIdempotencyKey(),
            actor: fixture.actors.counter,
            storeId: fixture.storeId,
          },
          { database: ctx.db },
        ),
      ).rejects.toThrow(/no stock on hand/i);
    });
  });

  it("posts the counted balance even when stock moved after the sheet was opened", async () => {
    await withInventoryFacility(async (fixture) => {
      const { facility, storeId, batchA, actors } = fixture;
      await fixture.stockIn(batchA, 10);

      const created = await createStockTake(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.counter,
          storeId,
        },
        { database: ctx.db },
      );
      const opened = await getStockTake(ctx.db, facility.id, created.stockTakeId);
      const line = opened!.lines[0];
      await recordStockTakeCounts(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.counter,
          stockTakeId: created.stockTakeId,
          lines: [{ lineId: line.id, countedQuantity: 9 }],
        },
        { database: ctx.db },
      );
      await submitStockTake(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.counter,
          stockTakeId: created.stockTakeId,
        },
        { database: ctx.db },
      );

      // A movement lands between the count and the approval.
      await fixture.stockIn(batchA, 2);

      const approved = await approveStockTake(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.approver,
          stockTakeId: created.stockTakeId,
        },
        { database: ctx.db },
      );
      expect(approved.netVariance).toBe(-1);
      // Counted 9 is the physical truth, so the ledger ends at 9, not 11.
      expect(await fixture.balance(batchA)).toBe(9);
    });
  });
});

describe("supplier returns", () => {
  it("returns goods, credits the invoice and posts a balanced journal", async () => {
    await withInventoryFacility(async (fixture) => {
      const { facility, actors } = fixture;
      const invoice = await fixture.createInvoice({ label: "RET", quantity: 10, unitCost: "10.00" });

      const created = await createSupplierReturn(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.preparer,
          supplierInvoiceId: invoice.invoiceId,
          reason: "Damaged on arrival",
          creditNoteNo: "CN-001",
          lines: [{ goodsReceiptLineId: invoice.receiptLineId, quantity: 4 }],
        },
        { database: ctx.db },
      );
      expect(created.returnNo).toMatch(/^[A-Z0-9-]+-SRT-\d{2}-\d{5}$/);
      expect(created.total).toBe("40.00");

      await expect(
        approveSupplierReturn(
          {
            facilityId: facility.id,
            idempotencyKey: newIdempotencyKey(),
            actor: actors.preparer,
            supplierReturnId: created.supplierReturnId,
          },
          { database: ctx.db },
        ),
      ).rejects.toThrow(/cannot approve a return they prepared/i);

      const approved = await approveSupplierReturn(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.approver,
          supplierReturnId: created.supplierReturnId,
        },
        { database: ctx.db },
      );
      expect(approved.status).toBe("approved");
      expect(await fixture.balance(invoice.batchId)).toBe(6);

      const ledgerRows = await ctx.db
        .select()
        .from(stockLedger)
        .where(
          and(
            eq(stockLedger.facilityId, facility.id),
            eq(stockLedger.reason, "purchase_return"),
          ),
        );
      expect(ledgerRows).toHaveLength(1);
      expect(ledgerRows[0]).toMatchObject({
        qtyDelta: -4,
        refType: "supplier_return",
      });

      const journals = await ctx.db
        .select()
        .from(journalEntries)
        .where(
          and(
            eq(journalEntries.facilityId, facility.id),
            eq(journalEntries.sourceType, "supplier_return"),
          ),
        );
      expect(journals).toHaveLength(1);
      const journalLinesRows = await ctx.db
        .select()
        .from(journalLines)
        .where(eq(journalLines.entryId, journals[0].id));
      expect(assertBalancedJournal(journalLinesRows).balanced).toBe(true);
      expect(
        journalLinesRows.find((line) => Number(line.debit) > 0)?.debit,
      ).toBe("40.00");

      const credited = await getSupplierInvoice(ctx.db, facility.id, invoice.invoiceId);
      expect(credited?.creditedAmount).toBe("40.00");
      expect(credited?.lines[0].returnedQuantity).toBe(4);
      expect((await getProcurementOverview(ctx.db, facility.id)).unpaidInvoiceAmount).toBe(
        "60.00",
      );

      const detail = await getSupplierReturn(
        ctx.db,
        facility.id,
        created.supplierReturnId,
      );
      expect(detail?.creditNoteNo).toBe("CN-001");
      expect(detail?.lines).toHaveLength(1);

      const auditRows = await ctx.db
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.facilityId, facility.id),
            sql`${auditLog.action} like 'procurement.supplierReturn.%'`,
          ),
        );
      expect(auditRows).toHaveLength(2);

      const outboxRows = await ctx.db
        .select({ tableName: syncOutbox.tableName })
        .from(syncOutbox)
        .where(
          and(
            eq(syncOutbox.facilityId, facility.id),
            inArray(syncOutbox.tableName, ["supplier_returns", "supplier_return_lines"]),
          ),
        );
      expect(new Set(outboxRows.map((row) => row.tableName))).toEqual(
        new Set(["supplier_returns", "supplier_return_lines"]),
      );

      await expectDatabaseError(
        ctx.db.delete(supplierReturns).where(eq(supplierReturns.id, created.supplierReturnId)),
        /supplier_returns cannot be hard-deleted/i,
      );
      await expectDatabaseError(
        ctx.db
          .delete(supplierReturnLines)
          .where(eq(supplierReturnLines.supplierReturnId, created.supplierReturnId)),
        /supplier_return_lines cannot be hard-deleted/i,
      );
    });
  });

  it("caps returns at the invoiced quantity, including earlier returns", async () => {
    await withInventoryFacility(async (fixture) => {
      const { facility, actors } = fixture;
      const invoice = await fixture.createInvoice({ label: "CAP", quantity: 10 });

      await expect(
        createSupplierReturn(
          {
            facilityId: facility.id,
            idempotencyKey: newIdempotencyKey(),
            actor: actors.preparer,
            supplierInvoiceId: invoice.invoiceId,
            reason: "Too many",
            lines: [{ goodsReceiptLineId: invoice.receiptLineId, quantity: 11 }],
          },
          { database: ctx.db },
        ),
      ).rejects.toThrow(/can still be returned/i);

      const first = await createSupplierReturn(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.preparer,
          supplierInvoiceId: invoice.invoiceId,
          reason: "First batch damaged",
          lines: [{ goodsReceiptLineId: invoice.receiptLineId, quantity: 4 }],
        },
        { database: ctx.db },
      );
      await approveSupplierReturn(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.approver,
          supplierReturnId: first.supplierReturnId,
        },
        { database: ctx.db },
      );

      await expect(
        createSupplierReturn(
          {
            facilityId: facility.id,
            idempotencyKey: newIdempotencyKey(),
            actor: actors.preparer,
            supplierInvoiceId: invoice.invoiceId,
            reason: "Second batch damaged",
            lines: [{ goodsReceiptLineId: invoice.receiptLineId, quantity: 7 }],
          },
          { database: ctx.db },
        ),
      ).rejects.toThrow(/can still be returned/i);

      const second = await createSupplierReturn(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.preparer,
          supplierInvoiceId: invoice.invoiceId,
          reason: "Second batch damaged",
          lines: [{ goodsReceiptLineId: invoice.receiptLineId, quantity: 6 }],
        },
        { database: ctx.db },
      );
      await approveSupplierReturn(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.approver,
          supplierReturnId: second.supplierReturnId,
        },
        { database: ctx.db },
      );

      const invoiceAfter = await getSupplierInvoice(ctx.db, facility.id, invoice.invoiceId);
      expect(invoiceAfter?.creditedAmount).toBe("100.00");
      expect((await getProcurementOverview(ctx.db, facility.id)).unpaidInvoiceAmount).toBe(
        "0.00",
      );
      expect(await listSupplierReturns(ctx.db, facility.id)).toHaveLength(2);
    });
  });

  it("refuses to return stock that is no longer on hand", async () => {
    await withInventoryFacility(async (fixture) => {
      const { facility, actors } = fixture;
      const invoice = await fixture.createInvoice({
        label: "SHORT",
        quantity: 10,
        stockQuantity: 2,
      });

      const created = await createSupplierReturn(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.preparer,
          supplierInvoiceId: invoice.invoiceId,
          reason: "Damaged",
          lines: [{ goodsReceiptLineId: invoice.receiptLineId, quantity: 4 }],
        },
        { database: ctx.db },
      );

      await expect(
        approveSupplierReturn(
          {
            facilityId: facility.id,
            idempotencyKey: newIdempotencyKey(),
            actor: actors.approver,
            supplierReturnId: created.supplierReturnId,
          },
          { database: ctx.db },
        ),
      ).rejects.toThrow(/only 2 remain in stock/i);
      expect(await fixture.balance(invoice.batchId)).toBe(2);
    });
  });

  it("cancels a draft return without touching stock", async () => {
    await withInventoryFacility(async (fixture) => {
      const { facility, actors } = fixture;
      const invoice = await fixture.createInvoice({ label: "CANCEL", quantity: 5 });

      const created = await createSupplierReturn(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.preparer,
          supplierInvoiceId: invoice.invoiceId,
          reason: "Wrong item picked",
          lines: [{ goodsReceiptLineId: invoice.receiptLineId, quantity: 2 }],
        },
        { database: ctx.db },
      );
      const cancelled = await cancelSupplierReturn(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          actor: actors.preparer,
          supplierReturnId: created.supplierReturnId,
          reason: "Wrong item picked",
        },
        { database: ctx.db },
      );
      expect(cancelled.status).toBe("cancelled");
      expect(await fixture.balance(invoice.batchId)).toBe(5);
      expect(
        (await getSupplierInvoice(ctx.db, facility.id, invoice.invoiceId))?.creditedAmount,
      ).toBe("0.00");
    });
  });
});
