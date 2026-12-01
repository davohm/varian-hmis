import { sql } from "drizzle-orm";
import {
  customType,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { REPORT_EMBEDDING_DIMENSIONS } from "../../../lib/report-search";
import { newId } from "../../../lib/uuid";

import { encounters, patients } from "./patients";
import { auditColumns, facilities } from "./tenancy";

/**
 * pgvector does not have a built-in Drizzle column type. The driver value is
 * the vector literal text accepted by Postgres; reads parse it back to numbers.
 */
export const vector = customType<{
  data: number[];
  driverData: string;
  config: { dimensions: number };
  configRequired: true;
}>({
  dataType(config) {
    return `vector(${config.dimensions})`;
  },
  toDriver(value) {
    if (!Array.isArray(value) || value.length !== REPORT_EMBEDDING_DIMENSIONS) {
      throw new Error(`Embedding must contain ${REPORT_EMBEDDING_DIMENSIONS} dimensions`);
    }
    if (!value.every((item) => typeof item === "number" && Number.isFinite(item))) {
      throw new Error("Embedding contains a non-finite value");
    }
    return `[${value.join(",")}]`;
  },
  fromDriver(value) {
    if (typeof value !== "string") return [];
    return value
      .replace(/^\[/, "")
      .replace(/\]$/, "")
      .split(",")
      .map((item) => Number(item.trim()))
      .filter((item) => Number.isFinite(item));
  },
});

export const tsvector = customType<{ data: string; driverData: string }>({
  dataType() {
    return "tsvector";
  },
});

/**
 * Derived, facility-scoped text chunks with local embeddings. Rows are never
 * hard-deleted: a new report version supersedes the previous active chunks.
 * HNSW and GIN indexes are declared in migration 0040 because Drizzle does not
 * express those access methods.
 */
export const reportChunks = pgTable(
  "report_chunks",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    facilityId: uuid("facility_id")
      .notNull()
      .references(() => facilities.id, { onDelete: "restrict" }),
    reportId: uuid("report_id").notNull(),
    encounterId: uuid("encounter_id")
      .notNull()
      .references(() => encounters.id, { onDelete: "restrict" }),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "restrict" }),
    reportVersion: integer("report_version").notNull(),
    section: text("section").notNull(),
    chunkIndex: integer("chunk_index").notNull(),
    chunkText: text("chunk_text").notNull(),
    searchTsv: tsvector("search_tsv").generatedAlwaysAs(
      sql`to_tsvector('english'::regconfig, "chunk_text")`,
    ),
    embedding: vector("embedding", { dimensions: REPORT_EMBEDDING_DIMENSIONS }).notNull(),
    embeddingModel: text("embedding_model").notNull(),
    embeddingVersion: integer("embedding_version").notNull(),
    status: text("status").notNull().default("active"),
    ...auditColumns,
  },
  (table) => ({
    facilityReportIdx: index("report_chunks_facility_report_idx").on(table.facilityId, table.reportId),
    facilityPatientIdx: index("report_chunks_facility_patient_idx").on(table.facilityId, table.patientId),
    facilityModelIdx: index("report_chunks_facility_model_idx").on(
      table.facilityId,
      table.embeddingModel,
      table.embeddingVersion,
    ),
    exactChunkIdx: uniqueIndex("report_chunks_exact_chunk_idx").on(
      table.facilityId,
      table.reportId,
      table.reportVersion,
      table.chunkIndex,
      table.embeddingModel,
      table.embeddingVersion,
    ),
  }),
);

export type ReportChunkRow = typeof reportChunks.$inferSelect;
export type NewReportChunkRow = typeof reportChunks.$inferInsert;
