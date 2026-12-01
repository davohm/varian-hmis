import { date, index, integer, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";

import { newId } from "../../../lib/uuid";

import { encounters, patients } from "./patients";
import { staffProfiles } from "./staff";
import { auditColumns, branches, facilities, rooms } from "./tenancy";

export const appointmentStatusEnum = pgEnum("appointment_status", [
  "scheduled",
  "confirmed",
  "checked_in",
  "completed",
  "cancelled",
  "no_show",
]);

/** How the appointment reached the book; recall bookings keep their own source. */
export const appointmentSourceEnum = pgEnum("appointment_source", [
  "walk_in",
  "phone",
  "online",
  "referral",
  "recall",
]);

export const recallStatusEnum = pgEnum("recall_status", [
  "pending",
  "contacted",
  "booked",
  "completed",
  "cancelled",
]);

/**
 * A booked visit. Checking one in opens the encounter and queue entry the rest
 * of the clinical chain already understands, so appointments never duplicate
 * visit logic.
 */
export const appointments = pgTable(
  "appointments",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    facilityId: uuid("facility_id")
      .notNull()
      .references(() => facilities.id, { onDelete: "restrict" }),
    branchId: uuid("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "restrict" }),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "restrict" }),
    appointmentNo: varchar("appointment_no", { length: 40 }).notNull(),
    status: appointmentStatusEnum("status").notNull().default("scheduled"),
    source: appointmentSourceEnum("source").notNull().default("phone"),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull(),
    durationMinutes: integer("duration_minutes").notNull().default(20),
    department: text("department").notNull().default("Triage"),
    roomId: uuid("room_id").references(() => rooms.id, { onDelete: "restrict" }),
    practitionerId: uuid("practitioner_id").references(() => staffProfiles.id, {
      onDelete: "restrict",
    }),
    reason: text("reason"),
    notes: text("notes"),
    encounterId: uuid("encounter_id").references(() => encounters.id, { onDelete: "restrict" }),
    checkedInAt: timestamp("checked_in_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledReason: text("cancelled_reason"),
    remindedAt: timestamp("reminded_at", { withTimezone: true }),
    ...auditColumns,
  },
  (table) => ({
    facilityNoIdx: uniqueIndex("appointments_facility_no_idx").on(
      table.facilityId,
      table.appointmentNo,
    ),
    facilityScheduleIdx: index("appointments_facility_schedule_idx").on(
      table.facilityId,
      table.branchId,
      table.scheduledFor,
    ),
    facilityStatusIdx: index("appointments_facility_status_idx").on(
      table.facilityId,
      table.status,
      table.scheduledFor,
    ),
    facilityPatientIdx: index("appointments_facility_patient_idx").on(
      table.facilityId,
      table.patientId,
    ),
  }),
);

/**
 * A patient the clinic needs to bring back: immunisation, ANC, chronic care or
 * a doctor's follow-up instruction. Booking a recall creates the appointment
 * and links it, so one row always explains why the patient is on the schedule.
 */
export const patientRecalls = pgTable(
  "patient_recalls",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    facilityId: uuid("facility_id")
      .notNull()
      .references(() => facilities.id, { onDelete: "restrict" }),
    branchId: uuid("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "restrict" }),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "restrict" }),
    dueOn: date("due_on", { mode: "string" }).notNull(),
    reason: text("reason").notNull(),
    department: text("department").notNull().default("Triage"),
    practitionerId: uuid("practitioner_id").references(() => staffProfiles.id, {
      onDelete: "restrict",
    }),
    status: recallStatusEnum("status").notNull().default("pending"),
    appointmentId: uuid("appointment_id").references(() => appointments.id, {
      onDelete: "restrict",
    }),
    lastContactedAt: timestamp("last_contacted_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledReason: text("cancelled_reason"),
    notes: text("notes"),
    ...auditColumns,
  },
  (table) => ({
    facilityDueIdx: index("patient_recalls_facility_due_idx").on(
      table.facilityId,
      table.status,
      table.dueOn,
    ),
    facilityPatientIdx: index("patient_recalls_facility_patient_idx").on(
      table.facilityId,
      table.patientId,
    ),
  }),
);

export type Appointment = typeof appointments.$inferSelect;
export type NewAppointment = typeof appointments.$inferInsert;
export type PatientRecall = typeof patientRecalls.$inferSelect;
export type NewPatientRecall = typeof patientRecalls.$inferInsert;
export type AppointmentStatus = (typeof appointmentStatusEnum.enumValues)[number];
export type RecallStatus = (typeof recallStatusEnum.enumValues)[number];
