CREATE TYPE "public"."stock_take_status" AS ENUM('draft', 'submitted', 'approved', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."supplier_return_status" AS ENUM('draft', 'approved', 'cancelled');--> statement-breakpoint
ALTER TYPE "public"."stock_reason" ADD VALUE 'stock_take';--> statement-breakpoint
ALTER TYPE "public"."stock_reason" ADD VALUE 'purchase_return';--> statement-breakpoint
CREATE TABLE "stock_take_lines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"facility_id" uuid NOT NULL,
	"stock_take_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"system_quantity" integer NOT NULL,
	"counted_quantity" integer,
	"variance_quantity" integer,
	"unit_cost" numeric(12, 2) DEFAULT '0' NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_takes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"facility_id" uuid NOT NULL,
	"stock_take_no" varchar(40) NOT NULL,
	"store_id" uuid NOT NULL,
	"status" "stock_take_status" DEFAULT 'draft' NOT NULL,
	"description" text,
	"note" text,
	"submitted_by" text,
	"submitted_at" timestamp with time zone,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"posted_at" timestamp with time zone,
	"cancelled_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supplier_return_lines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"facility_id" uuid NOT NULL,
	"supplier_return_id" uuid NOT NULL,
	"goods_receipt_line_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"batch_id" uuid,
	"quantity" integer NOT NULL,
	"unit_cost" numeric(12, 2) NOT NULL,
	"line_total" numeric(14, 2) NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supplier_returns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"facility_id" uuid NOT NULL,
	"return_no" varchar(40) NOT NULL,
	"supplier_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"supplier_invoice_id" uuid NOT NULL,
	"goods_receipt_id" uuid NOT NULL,
	"status" "supplier_return_status" DEFAULT 'draft' NOT NULL,
	"reason" text NOT NULL,
	"credit_note_no" varchar(64),
	"total_amount" numeric(14, 2) NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"journal_entry_id" uuid,
	"cancelled_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "supplier_invoices" ADD COLUMN "credited_amount" numeric(14, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_take_lines" ADD CONSTRAINT "stock_take_lines_facility_id_facilities_id_fk" FOREIGN KEY ("facility_id") REFERENCES "public"."facilities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_take_lines" ADD CONSTRAINT "stock_take_lines_stock_take_id_stock_takes_id_fk" FOREIGN KEY ("stock_take_id") REFERENCES "public"."stock_takes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_take_lines" ADD CONSTRAINT "stock_take_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_take_lines" ADD CONSTRAINT "stock_take_lines_batch_id_item_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."item_batches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_takes" ADD CONSTRAINT "stock_takes_facility_id_facilities_id_fk" FOREIGN KEY ("facility_id") REFERENCES "public"."facilities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_takes" ADD CONSTRAINT "stock_takes_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return_lines" ADD CONSTRAINT "supplier_return_lines_facility_id_facilities_id_fk" FOREIGN KEY ("facility_id") REFERENCES "public"."facilities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return_lines" ADD CONSTRAINT "supplier_return_lines_supplier_return_id_supplier_returns_id_fk" FOREIGN KEY ("supplier_return_id") REFERENCES "public"."supplier_returns"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return_lines" ADD CONSTRAINT "supplier_return_lines_goods_receipt_line_id_goods_receipt_lines_id_fk" FOREIGN KEY ("goods_receipt_line_id") REFERENCES "public"."goods_receipt_lines"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return_lines" ADD CONSTRAINT "supplier_return_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return_lines" ADD CONSTRAINT "supplier_return_lines_batch_id_item_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."item_batches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_facility_id_facilities_id_fk" FOREIGN KEY ("facility_id") REFERENCES "public"."facilities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_supplier_invoice_id_supplier_invoices_id_fk" FOREIGN KEY ("supplier_invoice_id") REFERENCES "public"."supplier_invoices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_goods_receipt_id_goods_receipts_id_fk" FOREIGN KEY ("goods_receipt_id") REFERENCES "public"."goods_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_take_lines_take_batch_idx" ON "stock_take_lines" USING btree ("stock_take_id","batch_id");--> statement-breakpoint
CREATE INDEX "stock_take_lines_facility_idx" ON "stock_take_lines" USING btree ("facility_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_takes_facility_no_idx" ON "stock_takes" USING btree ("facility_id","stock_take_no");--> statement-breakpoint
CREATE INDEX "stock_takes_facility_store_status_idx" ON "stock_takes" USING btree ("facility_id","store_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_takes_open_store_idx" ON "stock_takes" USING btree ("facility_id","store_id") WHERE "stock_takes"."status" in ('draft', 'submitted');--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_return_lines_return_receipt_line_idx" ON "supplier_return_lines" USING btree ("supplier_return_id","goods_receipt_line_id");--> statement-breakpoint
CREATE INDEX "supplier_return_lines_facility_idx" ON "supplier_return_lines" USING btree ("facility_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_returns_facility_no_idx" ON "supplier_returns" USING btree ("facility_id","return_no");--> statement-breakpoint
CREATE INDEX "supplier_returns_facility_supplier_idx" ON "supplier_returns" USING btree ("facility_id","supplier_id");--> statement-breakpoint
CREATE INDEX "supplier_returns_invoice_idx" ON "supplier_returns" USING btree ("supplier_invoice_id");--> statement-breakpoint
-- Stock take and supplier return evidence is part of the inventory audit trail:
-- synced with outbox capture and never hard-deleted.
INSERT INTO sync_tables (table_name, append_only, business_key, capture, enabled, no_hard_delete) VALUES
  ('stock_takes', false, NULL, true, true, true),
  ('stock_take_lines', false, NULL, true, true, true),
  ('supplier_returns', false, NULL, true, true, true),
  ('supplier_return_lines', false, NULL, true, true, true)
ON CONFLICT (table_name) DO UPDATE SET
  append_only = EXCLUDED.append_only,
  capture = EXCLUDED.capture,
  enabled = EXCLUDED.enabled,
  no_hard_delete = true;--> statement-breakpoint
DO $$
DECLARE
  protected_table text;
BEGIN
  FOREACH protected_table IN ARRAY ARRAY['stock_takes', 'stock_take_lines', 'supplier_returns', 'supplier_return_lines']::text[]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS protected_record_no_delete_trigger ON %I', protected_table);
    EXECUTE format(
      'CREATE TRIGGER protected_record_no_delete_trigger BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION protected_record_no_delete()',
      protected_table
    );
    EXECUTE format('DROP TRIGGER IF EXISTS capture_change_trigger ON %I', protected_table);
    EXECUTE format(
      'CREATE TRIGGER capture_change_trigger AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION capture_change()',
      protected_table
    );
  END LOOP;
END;
$$;