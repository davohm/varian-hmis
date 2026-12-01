-- pgvector stores report-text embeddings, not imaging bytes. The deployment
-- images use pgvector/pgvector:pg17 so this extension is available on every node.
CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "report_chunks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"facility_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"encounter_id" uuid NOT NULL,
	"patient_id" uuid NOT NULL,
	"report_version" integer NOT NULL,
	"section" text NOT NULL,
	"chunk_index" integer NOT NULL,
	"chunk_text" text NOT NULL,
	"search_tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, "chunk_text")) STORED,
	"embedding" vector(768) NOT NULL,
	"embedding_model" text NOT NULL,
	"embedding_version" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "report_chunks" ADD CONSTRAINT "report_chunks_facility_id_facilities_id_fk" FOREIGN KEY ("facility_id") REFERENCES "public"."facilities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_chunks" ADD CONSTRAINT "report_chunks_encounter_id_encounters_id_fk" FOREIGN KEY ("encounter_id") REFERENCES "public"."encounters"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_chunks" ADD CONSTRAINT "report_chunks_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_chunks_facility_report_idx" ON "report_chunks" USING btree ("facility_id","report_id");--> statement-breakpoint
CREATE INDEX "report_chunks_facility_patient_idx" ON "report_chunks" USING btree ("facility_id","patient_id");--> statement-breakpoint
CREATE INDEX "report_chunks_facility_model_idx" ON "report_chunks" USING btree ("facility_id","embedding_model","embedding_version");--> statement-breakpoint
CREATE UNIQUE INDEX "report_chunks_exact_chunk_idx" ON "report_chunks" USING btree ("facility_id","report_id","report_version","chunk_index","embedding_model","embedding_version");--> statement-breakpoint
-- Full-text and approximate search are both required: negation and exact codes
-- come from tsvector, paraphrase matches come from HNSW cosine distance.
CREATE INDEX IF NOT EXISTS "report_chunks_search_tsv_gin_idx" ON "report_chunks" USING gin ("search_tsv");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "report_chunks_embedding_hnsw_idx" ON "report_chunks" USING hnsw ("embedding" vector_cosine_ops) WITH (m = 16, ef_construction = 64);--> statement-breakpoint
-- report_chunks are derived from synced report text and regenerated locally on
-- each node. Register the table so deletes stay protected, but disable outbox
-- capture: embeddings must not travel through the clinical sync channel.
INSERT INTO sync_tables (table_name, append_only, business_key, capture, enabled, no_hard_delete) VALUES
  ('report_chunks', false, NULL, false, false, true)
ON CONFLICT (table_name) DO UPDATE SET
  append_only = EXCLUDED.append_only,
  capture = EXCLUDED.capture,
  enabled = EXCLUDED.enabled,
  no_hard_delete = true;--> statement-breakpoint
DO $$
BEGIN
  DROP TRIGGER IF EXISTS protected_record_no_delete_trigger ON report_chunks;
  CREATE TRIGGER protected_record_no_delete_trigger BEFORE DELETE ON report_chunks
    FOR EACH ROW EXECUTE FUNCTION protected_record_no_delete();
END;
$$;