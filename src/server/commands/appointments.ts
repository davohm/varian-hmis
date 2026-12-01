import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { newId } from "@/lib/uuid";
import { recordAudit } from "@/server/audit";
import {
  appointments,
  branches,
  encounters,
  facilities,
  patientRecalls,
  patients,
  queueEntries,
  rooms,
  staffProfiles,
} from "@/server/db/schema";
import { publishEvent } from "@/server/events";
import { nextFormattedNumber } from "@/server/numbering";

import { actorSchema, runCommand, type CommandOptions, type CommandTransaction } from "./run";

const isoDateTime = z.string().datetime({ offset: true });
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected a YYYY-MM-DD date");
const departmentSchema = z.string().trim().min(1).max(80);
const reasonSchema = z.string().trim().max(500).nullable().optional();
const notesSchema = z.string().trim().max(2000).nullable().optional();

const APPOINTMENT_ACTIVE_STATUSES: string[] = ["scheduled", "confirmed"];
/** Queues the existing screens can see. Every other service enters via triage. */
const QUEUE_DEPARTMENTS = new Set(["Triage", "Doctor"]);
const RECALL_OPEN_STATUSES: string[] = ["pending", "contacted"];
const RECALL_BOOKABLE_STATUSES: string[] = ["pending", "contacted"];

async function requireFacility(tx: CommandTransaction, facilityId: string) {
  const rows = await tx
    .select({ id: facilities.id, code: facilities.code })
    .from(facilities)
    .where(eq(facilities.id, facilityId))
    .limit(1);
  const facility = rows[0];
  if (!facility) throw new Error("Facility not found");
  return facility;
}

async function requireBranch(
  tx: CommandTransaction,
  facilityId: string,
  branchId: string,
) {
  const rows = await tx
    .select({ id: branches.id })
    .from(branches)
    .where(and(eq(branches.id, branchId), eq(branches.facilityId, facilityId)))
    .limit(1);
  if (!rows[0]) throw new Error("Branch does not belong to the facility");
  return rows[0];
}

async function requirePatient(
  tx: CommandTransaction,
  facilityId: string,
  patientId: string,
) {
  const rows = await tx
    .select({
      id: patients.id,
      mrn: patients.mrn,
      firstName: patients.firstName,
      lastName: patients.lastName,
      payerType: patients.payerType,
    })
    .from(patients)
    .where(and(eq(patients.id, patientId), eq(patients.facilityId, facilityId)))
    .limit(1);
  const patient = rows[0];
  if (!patient) throw new Error("Patient not found in this facility");
  return patient;
}

async function requireRoom(
  tx: CommandTransaction,
  facilityId: string,
  roomId: string,
) {
  const rows = await tx
    .select({ id: rooms.id })
    .from(rooms)
    .where(and(eq(rooms.id, roomId), eq(rooms.facilityId, facilityId)))
    .limit(1);
  if (!rows[0]) throw new Error("Room does not belong to the facility");
  return rows[0];
}

async function requirePractitioner(
  tx: CommandTransaction,
  practitionerId: string,
) {
  const rows = await tx
    .select({ id: staffProfiles.id, isActive: staffProfiles.isActive })
    .from(staffProfiles)
    .where(eq(staffProfiles.id, practitionerId))
    .limit(1);
  const practitioner = rows[0];
  if (!practitioner) throw new Error("Practitioner not found");
  if (!practitioner.isActive) throw new Error("Practitioner is not active");
  return practitioner;
}

function requireFutureSlot(scheduledFor: Date) {
  const cutoff = Date.now() - 15 * 60 * 1000;
  if (scheduledFor.getTime() < cutoff) {
    throw new Error("Appointments cannot be scheduled more than 15 minutes in the past");
  }
}

/* ----------------------------------------------------------------- bookings */

export const scheduleAppointmentSchema = z.object({
  facilityId: z.uuid(),
  idempotencyKey: z.uuid(),
  actor: actorSchema,
  patientId: z.uuid(),
  branchId: z.uuid(),
  scheduledFor: isoDateTime,
  durationMinutes: z.number().int().min(5).max(240).default(20),
  department: departmentSchema.default("Consultation"),
  roomId: z.uuid().nullable().optional(),
  practitionerId: z.uuid().nullable().optional(),
  reason: reasonSchema,
  notes: notesSchema,
  source: z.enum(["walk_in", "phone", "online", "referral", "recall"]).default("phone"),
});

export type ScheduleAppointmentInput = z.input<typeof scheduleAppointmentSchema>;
export interface ScheduleAppointmentResult {
  appointmentId: string;
  appointmentNo: string;
  scheduledFor: string;
}

export async function scheduleAppointment(
  input: ScheduleAppointmentInput,
  options: CommandOptions = {},
): Promise<ScheduleAppointmentResult> {
  const values = scheduleAppointmentSchema.parse(input);
  const scheduledFor = new Date(values.scheduledFor);
  requireFutureSlot(scheduledFor);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "scheduleAppointment",
    async (tx) => {
      const facility = await requireFacility(tx, values.facilityId);
      await requireBranch(tx, values.facilityId, values.branchId);
      const patient = await requirePatient(tx, values.facilityId, values.patientId);
      if (values.roomId) await requireRoom(tx, values.facilityId, values.roomId);
      if (values.practitionerId) await requirePractitioner(tx, values.practitionerId);

      const appointmentNo = await nextFormattedNumber(tx, facility, "appointment");
      const appointmentId = newId();
      await tx.insert(appointments).values({
        id: appointmentId,
        facilityId: values.facilityId,
        branchId: values.branchId,
        patientId: patient.id,
        appointmentNo,
        status: "scheduled",
        source: values.source,
        scheduledFor,
        durationMinutes: values.durationMinutes,
        department: values.department,
        roomId: values.roomId ?? null,
        practitionerId: values.practitionerId ?? null,
        reason: values.reason ?? null,
        notes: values.notes ?? null,
        createdBy: values.actor.userId ?? null,
      });

      await recordAudit(tx, {
        facilityId: values.facilityId,
        userId: values.actor.userId,
        action: "appointment.schedule",
        module: "reception",
        entity: "appointments",
        entityId: appointmentId,
        details: {
          appointmentNo,
          patientId: patient.id,
          mrn: patient.mrn,
          scheduledFor: scheduledFor.toISOString(),
          department: values.department,
          source: values.source,
        },
        deviceId: values.actor.deviceId,
        ip: values.actor.ip,
      });
      await publishEvent(tx, {
        type: "appointment.scheduled",
        facilityId: values.facilityId,
        appointmentId,
        appointmentNo,
        patientId: patient.id,
        scheduledFor: scheduledFor.toISOString(),
      });

      return { appointmentId, appointmentNo, scheduledFor: scheduledFor.toISOString() };
    },
    options,
  );
}

export const confirmAppointmentSchema = z.object({
  facilityId: z.uuid(),
  idempotencyKey: z.uuid(),
  actor: actorSchema,
  appointmentId: z.uuid(),
});

export type ConfirmAppointmentInput = z.input<typeof confirmAppointmentSchema>;

export async function confirmAppointment(
  input: ConfirmAppointmentInput,
  options: CommandOptions = {},
): Promise<{ appointmentId: string }> {
  const values = confirmAppointmentSchema.parse(input);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "confirmAppointment",
    async (tx) => {
      const rows = await tx
        .select({
          id: appointments.id,
          appointmentNo: appointments.appointmentNo,
          status: appointments.status,
          patientId: appointments.patientId,
        })
        .from(appointments)
        .where(
          and(
            eq(appointments.id, values.appointmentId),
            eq(appointments.facilityId, values.facilityId),
          ),
        )
        .limit(1);
      const appointment = rows[0];
      if (!appointment) throw new Error("Appointment not found in this facility");
      if (appointment.status === "confirmed") return { appointmentId: appointment.id };
      if (appointment.status !== "scheduled") {
        throw new Error("Only a scheduled appointment can be confirmed");
      }

      const now = new Date();
      await tx
        .update(appointments)
        .set({
          status: "confirmed",
          remindedAt: now,
          updatedAt: now,
          version: sql`${appointments.version} + 1`,
        })
        .where(eq(appointments.id, appointment.id));

      await recordAudit(tx, {
        facilityId: values.facilityId,
        userId: values.actor.userId,
        action: "appointment.confirm",
        module: "reception",
        entity: "appointments",
        entityId: appointment.id,
        details: { appointmentNo: appointment.appointmentNo, patientId: appointment.patientId },
        deviceId: values.actor.deviceId,
        ip: values.actor.ip,
      });
      await publishEvent(tx, {
        type: "appointment.confirmed",
        facilityId: values.facilityId,
        appointmentId: appointment.id,
      });

      return { appointmentId: appointment.id };
    },
    options,
  );
}

export const rescheduleAppointmentSchema = z.object({
  facilityId: z.uuid(),
  idempotencyKey: z.uuid(),
  actor: actorSchema,
  appointmentId: z.uuid(),
  scheduledFor: isoDateTime,
  durationMinutes: z.number().int().min(5).max(240).optional(),
  reason: z.string().trim().max(500).optional(),
});

export type RescheduleAppointmentInput = z.input<typeof rescheduleAppointmentSchema>;

export async function rescheduleAppointment(
  input: RescheduleAppointmentInput,
  options: CommandOptions = {},
): Promise<{ appointmentId: string; scheduledFor: string }> {
  const values = rescheduleAppointmentSchema.parse(input);
  const scheduledFor = new Date(values.scheduledFor);
  requireFutureSlot(scheduledFor);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "rescheduleAppointment",
    async (tx) => {
      const rows = await tx
        .select({
          id: appointments.id,
          appointmentNo: appointments.appointmentNo,
          status: appointments.status,
          previous: appointments.scheduledFor,
          patientId: appointments.patientId,
        })
        .from(appointments)
        .where(
          and(
            eq(appointments.id, values.appointmentId),
            eq(appointments.facilityId, values.facilityId),
          ),
        )
        .limit(1);
      const appointment = rows[0];
      if (!appointment) throw new Error("Appointment not found in this facility");
      if (!APPOINTMENT_ACTIVE_STATUSES.includes(appointment.status)) {
        throw new Error("Only scheduled or confirmed appointments can be moved");
      }

      await tx
        .update(appointments)
        .set({
          scheduledFor,
          ...(values.durationMinutes === undefined ? {} : { durationMinutes: values.durationMinutes }),
          status: "scheduled",
          updatedAt: new Date(),
          version: sql`${appointments.version} + 1`,
        })
        .where(eq(appointments.id, appointment.id));

      await recordAudit(tx, {
        facilityId: values.facilityId,
        userId: values.actor.userId,
        action: "appointment.reschedule",
        module: "reception",
        entity: "appointments",
        entityId: appointment.id,
        details: {
          appointmentNo: appointment.appointmentNo,
          from: appointment.previous,
          to: scheduledFor.toISOString(),
          reason: values.reason ?? null,
        },
        deviceId: values.actor.deviceId,
        ip: values.actor.ip,
      });
      await publishEvent(tx, {
        type: "appointment.rescheduled",
        facilityId: values.facilityId,
        appointmentId: appointment.id,
        scheduledFor: scheduledFor.toISOString(),
      });

      return { appointmentId: appointment.id, scheduledFor: scheduledFor.toISOString() };
    },
    options,
  );
}

export const cancelAppointmentSchema = z.object({
  facilityId: z.uuid(),
  idempotencyKey: z.uuid(),
  actor: actorSchema,
  appointmentId: z.uuid(),
  reason: z.string().trim().min(3).max(500),
});

export type CancelAppointmentInput = z.input<typeof cancelAppointmentSchema>;

export async function cancelAppointment(
  input: CancelAppointmentInput,
  options: CommandOptions = {},
): Promise<{ appointmentId: string }> {
  const values = cancelAppointmentSchema.parse(input);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "cancelAppointment",
    async (tx) => {
      const rows = await tx
        .select({
          id: appointments.id,
          appointmentNo: appointments.appointmentNo,
          status: appointments.status,
          patientId: appointments.patientId,
        })
        .from(appointments)
        .where(
          and(
            eq(appointments.id, values.appointmentId),
            eq(appointments.facilityId, values.facilityId),
          ),
        )
        .limit(1);
      const appointment = rows[0];
      if (!appointment) throw new Error("Appointment not found in this facility");
      if (appointment.status === "cancelled") return { appointmentId: appointment.id };
      if (appointment.status === "checked_in" || appointment.status === "completed") {
        throw new Error("A checked-in appointment is closed through the encounter, not cancelled");
      }

      const now = new Date();
      await tx
        .update(appointments)
        .set({
          status: "cancelled",
          cancelledAt: now,
          cancelledReason: values.reason,
          updatedAt: now,
          version: sql`${appointments.version} + 1`,
        })
        .where(eq(appointments.id, appointment.id));

      await recordAudit(tx, {
        facilityId: values.facilityId,
        userId: values.actor.userId,
        action: "appointment.cancel",
        module: "reception",
        entity: "appointments",
        entityId: appointment.id,
        details: { appointmentNo: appointment.appointmentNo, reason: values.reason },
        deviceId: values.actor.deviceId,
        ip: values.actor.ip,
      });
      await publishEvent(tx, {
        type: "appointment.cancelled",
        facilityId: values.facilityId,
        appointmentId: appointment.id,
      });

      return { appointmentId: appointment.id };
    },
    options,
  );
}

export const markAppointmentNoShowSchema = z.object({
  facilityId: z.uuid(),
  idempotencyKey: z.uuid(),
  actor: actorSchema,
  appointmentId: z.uuid(),
  reason: z.string().trim().max(500).optional(),
});

export type MarkAppointmentNoShowInput = z.input<typeof markAppointmentNoShowSchema>;

export async function markAppointmentNoShow(
  input: MarkAppointmentNoShowInput,
  options: CommandOptions = {},
): Promise<{ appointmentId: string }> {
  const values = markAppointmentNoShowSchema.parse(input);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "markAppointmentNoShow",
    async (tx) => {
      const rows = await tx
        .select({
          id: appointments.id,
          appointmentNo: appointments.appointmentNo,
          status: appointments.status,
          scheduledFor: appointments.scheduledFor,
        })
        .from(appointments)
        .where(
          and(
            eq(appointments.id, values.appointmentId),
            eq(appointments.facilityId, values.facilityId),
          ),
        )
        .limit(1);
      const appointment = rows[0];
      if (!appointment) throw new Error("Appointment not found in this facility");
      if (appointment.status !== "scheduled" && appointment.status !== "confirmed") {
        throw new Error("Only scheduled or confirmed appointments can be marked as no-show");
      }
      if (appointment.scheduledFor.getTime() > Date.now()) {
        throw new Error("An appointment can only be marked no-show after its start time");
      }

      const now = new Date();
      await tx
        .update(appointments)
        .set({ status: "no_show", updatedAt: now, version: sql`${appointments.version} + 1` })
        .where(eq(appointments.id, appointment.id));

      await recordAudit(tx, {
        facilityId: values.facilityId,
        userId: values.actor.userId,
        action: "appointment.no_show",
        module: "reception",
        entity: "appointments",
        entityId: appointment.id,
        details: { appointmentNo: appointment.appointmentNo, reason: values.reason ?? null },
        deviceId: values.actor.deviceId,
        ip: values.actor.ip,
      });
      await publishEvent(tx, {
        type: "appointment.no_show",
        facilityId: values.facilityId,
        appointmentId: appointment.id,
      });

      return { appointmentId: appointment.id };
    },
    options,
  );
}

/**
 * Turn a booking into the same encounter + queue entry a walk-in gets. The
 * appointment stays the single audit anchor, so the patient is never entered
 * twice for one visit.
 */
export const checkInAppointmentSchema = z.object({
  facilityId: z.uuid(),
  idempotencyKey: z.uuid(),
  actor: actorSchema,
  appointmentId: z.uuid(),
  priority: z.enum(["red", "yellow", "green", "normal"]).default("normal"),
});

export type CheckInAppointmentInput = z.input<typeof checkInAppointmentSchema>;
export interface CheckInAppointmentResult {
  appointmentId: string;
  encounterId: string;
  encounterNo: string;
  queueEntryId: string;
}

export async function checkInAppointment(
  input: CheckInAppointmentInput,
  options: CommandOptions = {},
): Promise<CheckInAppointmentResult> {
  const values = checkInAppointmentSchema.parse(input);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "checkInAppointment",
    async (tx) => {
      const rows = await tx
        .select({
          id: appointments.id,
          appointmentNo: appointments.appointmentNo,
          status: appointments.status,
          branchId: appointments.branchId,
          patientId: appointments.patientId,
          department: appointments.department,
          roomId: appointments.roomId,
          scheduledFor: appointments.scheduledFor,
        })
        .from(appointments)
        .where(
          and(
            eq(appointments.id, values.appointmentId),
            eq(appointments.facilityId, values.facilityId),
          ),
        )
        .limit(1);
      const appointment = rows[0];
      if (!appointment) throw new Error("Appointment not found in this facility");
      if (appointment.status === "checked_in" || appointment.status === "completed") {
        throw new Error("This appointment has already been checked in");
      }
      if (appointment.status !== "scheduled" && appointment.status !== "confirmed") {
        throw new Error("Only scheduled or confirmed appointments can be checked in");
      }

      const facility = await requireFacility(tx, values.facilityId);
      const patient = await requirePatient(tx, values.facilityId, appointment.patientId);

      const encounterNo = await nextFormattedNumber(tx, facility, "encounter");
      const encounterId = newId();
      const now = new Date();
      const queueDepartment = QUEUE_DEPARTMENTS.has(appointment.department)
        ? appointment.department
        : "Triage";
      await tx.insert(encounters).values({
        id: encounterId,
        facilityId: values.facilityId,
        branchId: appointment.branchId,
        patientId: patient.id,
        encounterNo,
        status: "open",
        payerType: patient.payerType,
        startedAt: now,
        createdBy: values.actor.userId ?? null,
      });

      const queueEntryId = newId();
      await tx.insert(queueEntries).values({
        id: queueEntryId,
        facilityId: values.facilityId,
        encounterId,
        patientId: patient.id,
        department: queueDepartment,
        roomId: appointment.roomId,
        priority: values.priority,
        status: "waiting",
        queuedAt: now,
        createdBy: values.actor.userId ?? null,
      });

      await tx
        .update(appointments)
        .set({
          status: "checked_in",
          encounterId,
          checkedInAt: now,
          updatedAt: now,
          version: sql`${appointments.version} + 1`,
        })
        .where(eq(appointments.id, appointment.id));

      await recordAudit(tx, {
        facilityId: values.facilityId,
        userId: values.actor.userId,
        action: "appointment.check_in",
        module: "reception",
        entity: "appointments",
        entityId: appointment.id,
        details: {
          appointmentNo: appointment.appointmentNo,
          encounterId,
          encounterNo,
          queueEntryId,
          department: queueDepartment,
          appointmentDepartment: appointment.department,
        },
        deviceId: values.actor.deviceId,
        ip: values.actor.ip,
      });
      await publishEvent(tx, {
        type: "appointment.checked_in",
        facilityId: values.facilityId,
        appointmentId: appointment.id,
        encounterId,
        queueEntryId,
      });
      await publishEvent(tx, {
        type: "encounter.started",
        facilityId: values.facilityId,
        encounterId,
        patientId: patient.id,
        encounterNo,
      });
      await publishEvent(tx, {
        type: "queue.queued",
        facilityId: values.facilityId,
        queueEntryId,
        encounterId,
        department: queueDepartment,
      });

      return { appointmentId: appointment.id, encounterId, encounterNo, queueEntryId };
    },
    options,
  );
}

/* ------------------------------------------------------------------ recalls */

export const createRecallSchema = z.object({
  facilityId: z.uuid(),
  idempotencyKey: z.uuid(),
  actor: actorSchema,
  patientId: z.uuid(),
  branchId: z.uuid(),
  dueOn: isoDate,
  reason: z.string().trim().min(3).max(500),
  department: departmentSchema.default("Consultation"),
  practitionerId: z.uuid().nullable().optional(),
  notes: notesSchema,
});

export type CreateRecallInput = z.input<typeof createRecallSchema>;

export async function createRecall(
  input: CreateRecallInput,
  options: CommandOptions = {},
): Promise<{ recallId: string }> {
  const values = createRecallSchema.parse(input);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "createRecall",
    async (tx) => {
      await requireBranch(tx, values.facilityId, values.branchId);
      const patient = await requirePatient(tx, values.facilityId, values.patientId);
      if (values.practitionerId) await requirePractitioner(tx, values.practitionerId);

      const recallId = newId();
      await tx.insert(patientRecalls).values({
        id: recallId,
        facilityId: values.facilityId,
        branchId: values.branchId,
        patientId: patient.id,
        dueOn: values.dueOn,
        reason: values.reason,
        department: values.department,
        practitionerId: values.practitionerId ?? null,
        status: "pending",
        notes: values.notes ?? null,
        createdBy: values.actor.userId ?? null,
      });

      await recordAudit(tx, {
        facilityId: values.facilityId,
        userId: values.actor.userId,
        action: "recall.create",
        module: "reception",
        entity: "patient_recalls",
        entityId: recallId,
        details: {
          patientId: patient.id,
          mrn: patient.mrn,
          dueOn: values.dueOn,
          reason: values.reason,
          department: values.department,
        },
        deviceId: values.actor.deviceId,
        ip: values.actor.ip,
      });
      await publishEvent(tx, {
        type: "recall.created",
        facilityId: values.facilityId,
        recallId,
        patientId: patient.id,
        dueOn: values.dueOn,
      });

      return { recallId };
    },
    options,
  );
}

export const contactRecallSchema = z.object({
  facilityId: z.uuid(),
  idempotencyKey: z.uuid(),
  actor: actorSchema,
  recallId: z.uuid(),
  notes: notesSchema,
});

export type ContactRecallInput = z.input<typeof contactRecallSchema>;

export async function contactRecall(
  input: ContactRecallInput,
  options: CommandOptions = {},
): Promise<{ recallId: string }> {
  const values = contactRecallSchema.parse(input);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "contactRecall",
    async (tx) => {
      const rows = await tx
        .select({
          id: patientRecalls.id,
          status: patientRecalls.status,
          patientId: patientRecalls.patientId,
          notes: patientRecalls.notes,
        })
        .from(patientRecalls)
        .where(
          and(
            eq(patientRecalls.id, values.recallId),
            eq(patientRecalls.facilityId, values.facilityId),
          ),
        )
        .limit(1);
      const recall = rows[0];
      if (!recall) throw new Error("Recall not found in this facility");
      if (!RECALL_OPEN_STATUSES.includes(recall.status)) {
        throw new Error("Only pending or contacted recalls can be updated");
      }

      const now = new Date();
      await tx
        .update(patientRecalls)
        .set({
          status: "contacted",
          lastContactedAt: now,
          notes: values.notes ? [recall.notes, values.notes].filter(Boolean).join("\n") : recall.notes,
          updatedAt: now,
          version: sql`${patientRecalls.version} + 1`,
        })
        .where(eq(patientRecalls.id, recall.id));

      await recordAudit(tx, {
        facilityId: values.facilityId,
        userId: values.actor.userId,
        action: "recall.contact",
        module: "reception",
        entity: "patient_recalls",
        entityId: recall.id,
        details: { notes: values.notes ?? null },
        deviceId: values.actor.deviceId,
        ip: values.actor.ip,
      });
      await publishEvent(tx, {
        type: "recall.contacted",
        facilityId: values.facilityId,
        recallId: recall.id,
      });

      return { recallId: recall.id };
    },
    options,
  );
}

export const bookRecallSchema = z.object({
  facilityId: z.uuid(),
  idempotencyKey: z.uuid(),
  actor: actorSchema,
  recallId: z.uuid(),
  scheduledFor: isoDateTime,
  durationMinutes: z.number().int().min(5).max(240).default(20),
  practitionerId: z.uuid().nullable().optional(),
});

export type BookRecallInput = z.input<typeof bookRecallSchema>;
export interface BookRecallResult {
  recallId: string;
  appointmentId: string;
  appointmentNo: string;
  scheduledFor: string;
}

export async function bookRecall(
  input: BookRecallInput,
  options: CommandOptions = {},
): Promise<BookRecallResult> {
  const values = bookRecallSchema.parse(input);
  const scheduledFor = new Date(values.scheduledFor);
  requireFutureSlot(scheduledFor);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "bookRecall",
    async (tx) => {
      const rows = await tx
        .select({
          id: patientRecalls.id,
          status: patientRecalls.status,
          patientId: patientRecalls.patientId,
          branchId: patientRecalls.branchId,
          department: patientRecalls.department,
          reason: patientRecalls.reason,
        })
        .from(patientRecalls)
        .where(
          and(
            eq(patientRecalls.id, values.recallId),
            eq(patientRecalls.facilityId, values.facilityId),
          ),
        )
        .limit(1);
      const recall = rows[0];
      if (!recall) throw new Error("Recall not found in this facility");
      if (!RECALL_BOOKABLE_STATUSES.includes(recall.status)) {
        throw new Error("Only pending or contacted recalls can be booked");
      }

      const facility = await requireFacility(tx, values.facilityId);
      const patient = await requirePatient(tx, values.facilityId, recall.patientId);
      if (values.practitionerId) await requirePractitioner(tx, values.practitionerId);

      const appointmentNo = await nextFormattedNumber(tx, facility, "appointment");
      const appointmentId = newId();
      await tx.insert(appointments).values({
        id: appointmentId,
        facilityId: values.facilityId,
        branchId: recall.branchId,
        patientId: patient.id,
        appointmentNo,
        status: "scheduled",
        source: "recall",
        scheduledFor,
        durationMinutes: values.durationMinutes,
        department: recall.department,
        practitionerId: values.practitionerId ?? null,
        reason: recall.reason,
        createdBy: values.actor.userId ?? null,
      });

      const now = new Date();
      await tx
        .update(patientRecalls)
        .set({
          status: "booked",
          appointmentId,
          lastContactedAt: now,
          updatedAt: now,
          version: sql`${patientRecalls.version} + 1`,
        })
        .where(eq(patientRecalls.id, recall.id));

      await recordAudit(tx, {
        facilityId: values.facilityId,
        userId: values.actor.userId,
        action: "recall.book",
        module: "reception",
        entity: "patient_recalls",
        entityId: recall.id,
        details: {
          appointmentId,
          appointmentNo,
          scheduledFor: scheduledFor.toISOString(),
        },
        deviceId: values.actor.deviceId,
        ip: values.actor.ip,
      });
      await publishEvent(tx, {
        type: "recall.booked",
        facilityId: values.facilityId,
        recallId: recall.id,
        appointmentId,
        scheduledFor: scheduledFor.toISOString(),
      });
      await publishEvent(tx, {
        type: "appointment.scheduled",
        facilityId: values.facilityId,
        appointmentId,
        appointmentNo,
        patientId: patient.id,
        scheduledFor: scheduledFor.toISOString(),
      });

      return { recallId: recall.id, appointmentId, appointmentNo, scheduledFor: scheduledFor.toISOString() };
    },
    options,
  );
}

export const cancelRecallSchema = z.object({
  facilityId: z.uuid(),
  idempotencyKey: z.uuid(),
  actor: actorSchema,
  recallId: z.uuid(),
  reason: z.string().trim().min(3).max(500),
});

export type CancelRecallInput = z.input<typeof cancelRecallSchema>;

export async function cancelRecall(
  input: CancelRecallInput,
  options: CommandOptions = {},
): Promise<{ recallId: string }> {
  const values = cancelRecallSchema.parse(input);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "cancelRecall",
    async (tx) => {
      const rows = await tx
        .select({
          id: patientRecalls.id,
          status: patientRecalls.status,
          appointmentId: patientRecalls.appointmentId,
        })
        .from(patientRecalls)
        .where(
          and(
            eq(patientRecalls.id, values.recallId),
            eq(patientRecalls.facilityId, values.facilityId),
          ),
        )
        .limit(1);
      const recall = rows[0];
      if (!recall) throw new Error("Recall not found in this facility");
      if (recall.status === "cancelled") return { recallId: recall.id };

      const now = new Date();
      if (recall.appointmentId) {
        const appointmentRows = await tx
          .select({ id: appointments.id, status: appointments.status })
          .from(appointments)
          .where(
            and(
              eq(appointments.id, recall.appointmentId),
              eq(appointments.facilityId, values.facilityId),
              inArray(appointments.status, ["scheduled", "confirmed"]),
            ),
          )
          .limit(1);
        const appointment = appointmentRows[0];
        if (appointment) {
          await tx
            .update(appointments)
            .set({
              status: "cancelled",
              cancelledAt: now,
              cancelledReason: `Recall cancelled: ${values.reason}`,
              updatedAt: now,
              version: sql`${appointments.version} + 1`,
            })
            .where(eq(appointments.id, appointment.id));
          await publishEvent(tx, {
            type: "appointment.cancelled",
            facilityId: values.facilityId,
            appointmentId: appointment.id,
          });
        }
      }

      await tx
        .update(patientRecalls)
        .set({
          status: "cancelled",
          cancelledAt: now,
          cancelledReason: values.reason,
          updatedAt: now,
          version: sql`${patientRecalls.version} + 1`,
        })
        .where(eq(patientRecalls.id, recall.id));

      await recordAudit(tx, {
        facilityId: values.facilityId,
        userId: values.actor.userId,
        action: "recall.cancel",
        module: "reception",
        entity: "patient_recalls",
        entityId: recall.id,
        details: { reason: values.reason, appointmentId: recall.appointmentId },
        deviceId: values.actor.deviceId,
        ip: values.actor.ip,
      });
      await publishEvent(tx, {
        type: "recall.cancelled",
        facilityId: values.facilityId,
        recallId: recall.id,
      });

      return { recallId: recall.id };
    },
    options,
  );
}

export const completeRecallSchema = z.object({
  facilityId: z.uuid(),
  idempotencyKey: z.uuid(),
  actor: actorSchema,
  recallId: z.uuid(),
});

export type CompleteRecallInput = z.input<typeof completeRecallSchema>;

export async function completeRecall(
  input: CompleteRecallInput,
  options: CommandOptions = {},
): Promise<{ recallId: string }> {
  const values = completeRecallSchema.parse(input);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "completeRecall",
    async (tx) => {
      const rows = await tx
        .select({ id: patientRecalls.id, status: patientRecalls.status })
        .from(patientRecalls)
        .where(
          and(
            eq(patientRecalls.id, values.recallId),
            eq(patientRecalls.facilityId, values.facilityId),
          ),
        )
        .limit(1);
      const recall = rows[0];
      if (!recall) throw new Error("Recall not found in this facility");
      if (recall.status === "completed") return { recallId: recall.id };
      if (recall.status === "cancelled") throw new Error("A cancelled recall cannot be completed");

      const now = new Date();
      await tx
        .update(patientRecalls)
        .set({
          status: "completed",
          completedAt: now,
          updatedAt: now,
          version: sql`${patientRecalls.version} + 1`,
        })
        .where(eq(patientRecalls.id, recall.id));

      await recordAudit(tx, {
        facilityId: values.facilityId,
        userId: values.actor.userId,
        action: "recall.complete",
        module: "reception",
        entity: "patient_recalls",
        entityId: recall.id,
        deviceId: values.actor.deviceId,
        ip: values.actor.ip,
      });
      await publishEvent(tx, {
        type: "recall.completed",
        facilityId: values.facilityId,
        recallId: recall.id,
      });

      return { recallId: recall.id };
    },
    options,
  );
}
