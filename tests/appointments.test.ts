import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { newId, newIdempotencyKey } from "../src/lib/uuid";
import {
  bookRecall,
  cancelAppointment,
  cancelRecall,
  checkInAppointment,
  confirmAppointment,
  completeRecall,
  contactRecall,
  createRecall,
  markAppointmentNoShow,
  rescheduleAppointment,
  scheduleAppointment,
  type ScheduleAppointmentInput,
} from "../src/server/commands/appointments";
import { dischargeEncounter } from "../src/server/commands/clinical";
import { registerPatient, type RegisterPatientInput } from "../src/server/commands/patients";
import {
  appointments,
  auditLog,
  commandLog,
  encounters,
  patientRecalls,
  queueEntries,
  syncOutbox,
} from "../src/server/db/schema";
import { createEventSubscription, type DomainEvent } from "../src/server/events";
import {
  getScheduleSummary,
  listAppointments,
  listRecalls,
} from "../src/server/queries/appointments";

import {
  cleanupTestFacility,
  createTestDatabase,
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

async function withFacility<T>(
  run: (facility: { id: string; code: string }, branchId: string) => Promise<T>,
): Promise<T> {
  const facility = await insertTestFacility(ctx.db);
  const branchId = await insertTestBranch(ctx.db, facility.id);
  try {
    return await run(facility, branchId);
  } finally {
    await cleanupTestFacility(ctx.db, facility.id);
  }
}

function patientInput(
  facilityId: string,
  overrides: Partial<RegisterPatientInput> = {},
): RegisterPatientInput {
  return {
    facilityId,
    idempotencyKey: newIdempotencyKey(),
    firstName: "Amina",
    lastName: "Otieno",
    dob: "1990-04-12",
    sex: "female",
    phone: "0712345678",
    nationalId: `ID-${newId().slice(0, 8)}`,
    actor: { userId: "vitest" },
    ...overrides,
  };
}

async function registerTestPatient(facilityId: string) {
  return registerPatient(patientInput(facilityId), { database: ctx.db });
}

function at(minutesFromNow: number): string {
  return new Date(Date.now() + minutesFromNow * 60 * 1000).toISOString();
}

/** The date a branch would show for this instant, in the server's local time. */
function localDate(iso: string): string {
  const value = new Date(iso);
  const pad = (part: number) => `${part}`.padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

function scheduleInput(
  facilityId: string,
  patientId: string,
  branchId: string,
  overrides: Partial<ScheduleAppointmentInput> = {},
): ScheduleAppointmentInput {
  return {
    facilityId,
    idempotencyKey: newIdempotencyKey(),
    patientId,
    branchId,
    scheduledFor: at(60),
    department: "Triage",
    reason: "Follow-up review",
    actor: { userId: "vitest" },
    ...overrides,
  };
}

async function waitUntil(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Condition was not met before the deadline");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("appointment booking", () => {
  it("books an appointment, writes the audit trail and captures it for sync", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      const input = scheduleInput(facility.id, patient.patientId, branchId);

      const booked = await scheduleAppointment(input, { database: ctx.db });

      expect(booked.appointmentNo).toMatch(/^[A-Z0-9-]+-A-\d{2}-\d{6}$/);
      const [row] = await ctx.db
        .select()
        .from(appointments)
        .where(eq(appointments.id, booked.appointmentId));
      expect(row).toMatchObject({
        facilityId: facility.id,
        branchId,
        patientId: patient.patientId,
        status: "scheduled",
        department: "Triage",
        source: "phone",
      });
      expect(row?.scheduledFor).toBeInstanceOf(Date);

      const audits = await ctx.db
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.facilityId, facility.id),
            eq(auditLog.action, "appointment.schedule"),
          ),
        );
      expect(audits).toHaveLength(1);
      expect(audits[0]?.details).toMatchObject({ appointmentNo: booked.appointmentNo });

      const logged = await ctx.db
        .select()
        .from(commandLog)
        .where(eq(commandLog.idempotencyKey, input.idempotencyKey));
      expect(logged[0]?.command).toBe("scheduleAppointment");

      const outbox = await ctx.db
        .select()
        .from(syncOutbox)
        .where(
          and(
            eq(syncOutbox.facilityId, facility.id),
            eq(syncOutbox.tableName, "appointments"),
            eq(syncOutbox.recordId, booked.appointmentId),
          ),
        );
      expect(outbox.length).toBeGreaterThan(0);
    });
  });

  it("replays an identical idempotency key without creating a second booking", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      const input = scheduleInput(facility.id, patient.patientId, branchId);

      const first = await scheduleAppointment(input, { database: ctx.db });
      const second = await scheduleAppointment(input, { database: ctx.db });

      expect(second).toEqual(first);
      const rows = await ctx.db
        .select({ id: appointments.id })
        .from(appointments)
        .where(eq(appointments.facilityId, facility.id));
      expect(rows).toHaveLength(1);
    });
  });

  it("rejects a slot that is already in the past", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      await expect(
        scheduleAppointment(
          scheduleInput(facility.id, patient.patientId, branchId, { scheduledFor: at(-60) }),
          { database: ctx.db },
        ),
      ).rejects.toThrow(/15 minutes in the past/);
    });
  });

  it("moves a booking and keeps the appointment number", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      const booked = await scheduleAppointment(
        scheduleInput(facility.id, patient.patientId, branchId),
        { database: ctx.db },
      );

      const moved = await rescheduleAppointment(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          appointmentId: booked.appointmentId,
          scheduledFor: at(180),
          durationMinutes: 30,
          reason: "Patient asked for the afternoon",
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      expect(moved.scheduledFor).toBe(new Date(moved.scheduledFor).toISOString());
      const [row] = await ctx.db
        .select()
        .from(appointments)
        .where(eq(appointments.id, booked.appointmentId));
      expect(row).toMatchObject({ appointmentNo: booked.appointmentNo, durationMinutes: 30 });
      expect(row?.version).toBe(2);
    });
  });

  it("confirms a scheduled booking and leaves terminal bookings alone", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      const booked = await scheduleAppointment(
        scheduleInput(facility.id, patient.patientId, branchId),
        { database: ctx.db },
      );

      const confirmed = await confirmAppointment(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          appointmentId: booked.appointmentId,
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );
      expect(confirmed).toEqual({ appointmentId: booked.appointmentId });

      const [row] = await ctx.db
        .select()
        .from(appointments)
        .where(eq(appointments.id, booked.appointmentId));
      expect(row).toMatchObject({ status: "confirmed" });
      expect(row?.remindedAt).toBeInstanceOf(Date);

      // A repeat confirmation is harmless, but a cancelled booking is terminal.
      await confirmAppointment(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          appointmentId: booked.appointmentId,
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      await cancelAppointment(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          appointmentId: booked.appointmentId,
          reason: "Cancelled after confirmation",
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      await expect(
        confirmAppointment(
          {
            facilityId: facility.id,
            idempotencyKey: newIdempotencyKey(),
            appointmentId: booked.appointmentId,
            actor: { userId: "vitest" },
          },
          { database: ctx.db },
        ),
      ).rejects.toThrow(/Only a scheduled appointment/);
    });
  });

  it("cancels a booking with a reason and refuses to move it afterwards", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      const booked = await scheduleAppointment(
        scheduleInput(facility.id, patient.patientId, branchId),
        { database: ctx.db },
      );

      await cancelAppointment(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          appointmentId: booked.appointmentId,
          reason: "Patient moved to another county",
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      const [row] = await ctx.db
        .select()
        .from(appointments)
        .where(eq(appointments.id, booked.appointmentId));
      expect(row).toMatchObject({
        status: "cancelled",
        cancelledReason: "Patient moved to another county",
      });

      await expect(
        rescheduleAppointment(
          {
            facilityId: facility.id,
            idempotencyKey: newIdempotencyKey(),
            appointmentId: booked.appointmentId,
            scheduledFor: at(240),
            actor: { userId: "vitest" },
          },
          { database: ctx.db },
        ),
      ).rejects.toThrow(/Only scheduled or confirmed/);
    });
  });
});

describe("appointment check-in", () => {
  it("opens the encounter and queue entry a walk-in would get", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      const booked = await scheduleAppointment(
        scheduleInput(facility.id, patient.patientId, branchId),
        { database: ctx.db },
      );

      const events: DomainEvent[] = [];
      const subscription = createEventSubscription((event) => events.push(event));
      await subscription.listen();

      try {
        const checkedIn = await checkInAppointment(
          {
            facilityId: facility.id,
            idempotencyKey: newIdempotencyKey(),
            appointmentId: booked.appointmentId,
            actor: { userId: "vitest" },
          },
          { database: ctx.db },
        );

        expect(checkedIn.encounterNo).toMatch(/E-\d{2}-\d{6}$/);
        const [encounter] = await ctx.db
          .select()
          .from(encounters)
          .where(eq(encounters.id, checkedIn.encounterId));
        expect(encounter?.patientId).toBe(patient.patientId);

        const [queued] = await ctx.db
          .select()
          .from(queueEntries)
          .where(eq(queueEntries.encounterId, checkedIn.encounterId));
        expect(queued).toMatchObject({ department: "Triage", status: "waiting" });

        const [row] = await ctx.db
          .select()
          .from(appointments)
          .where(eq(appointments.id, booked.appointmentId));
        expect(row).toMatchObject({
          status: "checked_in",
          encounterId: checkedIn.encounterId,
        });
        expect(row?.checkedInAt).toBeInstanceOf(Date);

        await waitUntil(() =>
          events.some(
            (event) =>
              event.type === "appointment.checked_in" &&
              event.appointmentId === booked.appointmentId,
          ),
        );
        expect(
          events.find(
            (event) =>
              event.type === "encounter.started" && event.encounterId === checkedIn.encounterId,
          ),
        ).toMatchObject({ patientId: patient.patientId });
        expect(
          events.find(
            (event) => event.type === "queue.queued" && event.queueEntryId === checkedIn.queueEntryId,
          ),
        ).toMatchObject({ department: "Triage" });
      } finally {
        await subscription.close();
      }
    });
  });

  it("routes a specialist clinic booking through triage so it stays visible", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      const booked = await scheduleAppointment(
        scheduleInput(facility.id, patient.patientId, branchId, {
          department: "Immunisation",
        }),
        { database: ctx.db },
      );

      const checkedIn = await checkInAppointment(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          appointmentId: booked.appointmentId,
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      const [queued] = await ctx.db
        .select()
        .from(queueEntries)
        .where(eq(queueEntries.encounterId, checkedIn.encounterId));
      expect(queued?.department).toBe("Triage");
    });
  });

  it("refuses to check the same appointment in twice", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      const booked = await scheduleAppointment(
        scheduleInput(facility.id, patient.patientId, branchId),
        { database: ctx.db },
      );

      await checkInAppointment(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          appointmentId: booked.appointmentId,
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      await expect(
        checkInAppointment(
          {
            facilityId: facility.id,
            idempotencyKey: newIdempotencyKey(),
            appointmentId: booked.appointmentId,
            actor: { userId: "vitest" },
          },
          { database: ctx.db },
        ),
      ).rejects.toThrow(/already been checked in/);
    });
  });

  it("closes the booking when the encounter is discharged", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      const booked = await scheduleAppointment(
        scheduleInput(facility.id, patient.patientId, branchId),
        { database: ctx.db },
      );
      const checkedIn = await checkInAppointment(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          appointmentId: booked.appointmentId,
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      await dischargeEncounter(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          encounterId: checkedIn.encounterId,
          outcome: "discharged",
          outcomeNotes: "Reviewed and stable",
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      const [row] = await ctx.db
        .select()
        .from(appointments)
        .where(eq(appointments.id, booked.appointmentId));
      expect(row).toMatchObject({ status: "completed" });
      expect(row?.completedAt).toBeInstanceOf(Date);
    });
  });

  it("marks a missed booking as no-show only after its start time", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      const missed = await scheduleAppointment(
        scheduleInput(facility.id, patient.patientId, branchId, { scheduledFor: at(-5) }),
        { database: ctx.db },
      );
      const future = await scheduleAppointment(
        scheduleInput(facility.id, patient.patientId, branchId, { scheduledFor: at(90) }),
        { database: ctx.db },
      );

      await expect(
        markAppointmentNoShow(
          {
            facilityId: facility.id,
            idempotencyKey: newIdempotencyKey(),
            appointmentId: future.appointmentId,
            actor: { userId: "vitest" },
          },
          { database: ctx.db },
        ),
      ).rejects.toThrow(/after its start time/);

      await markAppointmentNoShow(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          appointmentId: missed.appointmentId,
          reason: "Did not attend and could not be reached",
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      const [row] = await ctx.db
        .select()
        .from(appointments)
        .where(eq(appointments.id, missed.appointmentId));
      expect(row?.status).toBe("no_show");
    });
  });
});

describe("appointment queries", () => {
  it("lists the day, counts statuses and reports due recalls", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      const slot = at(90);
      const date = localDate(slot);

      const waiting = await scheduleAppointment(
        scheduleInput(facility.id, patient.patientId, branchId, { scheduledFor: slot }),
        { database: ctx.db },
      );
      const checkedIn = await scheduleAppointment(
        scheduleInput(facility.id, patient.patientId, branchId, { scheduledFor: slot }),
        { database: ctx.db },
      );
      await checkInAppointment(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          appointmentId: checkedIn.appointmentId,
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );
      const cancelled = await scheduleAppointment(
        scheduleInput(facility.id, patient.patientId, branchId, { scheduledFor: slot }),
        { database: ctx.db },
      );
      await cancelAppointment(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          appointmentId: cancelled.appointmentId,
          reason: "Duplicate booking",
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      await createRecall(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          patientId: patient.patientId,
          branchId,
          dueOn: date,
          reason: "Review blood pressure",
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      const rows = await listAppointments(ctx.db, facility.id, { date, branchId });
      expect(rows.map((row) => row.id).sort()).toEqual(
        [waiting.appointmentId, checkedIn.appointmentId, cancelled.appointmentId].sort(),
      );
      expect(rows[0]).toMatchObject({ firstName: "Amina", department: "Triage" });

      const summary = await getScheduleSummary(ctx.db, facility.id, date, branchId);
      expect(summary).toMatchObject({
        total: 3,
        waiting: 1,
        checkedIn: 1,
        cancelled: 1,
        noShow: 0,
        recallsDue: 1,
        recallsOverdue: 0,
      });
    });
  });
});

describe("patient recalls", () => {
  it("creates, contacts and books a recall, linking the appointment", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      const dueOn = localDate(at(0));

      const { recallId } = await createRecall(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          patientId: patient.patientId,
          branchId,
          dueOn,
          reason: "Second vaccine dose",
          department: "Immunisation",
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      await contactRecall(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          recallId,
          notes: "Reached the patient; asked to come on Friday",
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      let [row] = await ctx.db.select().from(patientRecalls).where(eq(patientRecalls.id, recallId));
      expect(row).toMatchObject({ status: "contacted" });
      expect(row?.notes).toContain("asked to come on Friday");
      expect(row?.lastContactedAt).toBeInstanceOf(Date);

      const events: DomainEvent[] = [];
      const subscription = createEventSubscription((event) => events.push(event));
      await subscription.listen();

      try {
        const scheduledFor = at(120);
        const booked = await bookRecall(
          {
            facilityId: facility.id,
            idempotencyKey: newIdempotencyKey(),
            recallId,
            scheduledFor,
            durationMinutes: 20,
            actor: { userId: "vitest" },
          },
          { database: ctx.db },
        );

        const [appointment] = await ctx.db
          .select()
          .from(appointments)
          .where(eq(appointments.id, booked.appointmentId));
        expect(appointment).toMatchObject({
          source: "recall",
          department: "Immunisation",
          reason: "Second vaccine dose",
        });

        [row] = await ctx.db.select().from(patientRecalls).where(eq(patientRecalls.id, recallId));
        expect(row).toMatchObject({ status: "booked", appointmentId: booked.appointmentId });

        await waitUntil(() =>
          events.some((event) => event.type === "recall.booked" && event.recallId === recallId),
        );
        expect(
          events.find(
            (event) =>
              event.type === "appointment.scheduled" &&
              event.appointmentId === booked.appointmentId,
          ),
        ).toMatchObject({ appointmentNo: booked.appointmentNo });
      } finally {
        await subscription.close();
      }
    });
  });

  it("cancelling a booked recall cancels its future appointment", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      const { recallId } = await createRecall(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          patientId: patient.patientId,
          branchId,
          dueOn: localDate(at(0)),
          reason: "ANC review",
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );
      const booked = await bookRecall(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          recallId,
          scheduledFor: at(150),
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      await cancelRecall(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          recallId,
          reason: "Patient delivered at another facility",
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      const [recall] = await ctx.db
        .select()
        .from(patientRecalls)
        .where(eq(patientRecalls.id, recallId));
      expect(recall?.status).toBe("cancelled");

      const [appointment] = await ctx.db
        .select()
        .from(appointments)
        .where(eq(appointments.id, booked.appointmentId));
      expect(appointment?.status).toBe("cancelled");

      await expect(
        completeRecall(
          {
            facilityId: facility.id,
            idempotencyKey: newIdempotencyKey(),
            recallId,
            actor: { userId: "vitest" },
          },
          { database: ctx.db },
        ),
      ).rejects.toThrow(/cancelled recall cannot be completed/);
    });
  });

  it("computes overdue days and hides cancelled recalls from the open worklist", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      const overdueDate = localDate(at(-4 * 24 * 60));

      const { recallId } = await createRecall(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          patientId: patient.patientId,
          branchId,
          dueOn: overdueDate,
          reason: "Repeat HbA1c",
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      const open = await listRecalls(ctx.db, facility.id, { branchId });
      expect(open[0]).toMatchObject({
        id: recallId,
        status: "pending",
        daysOverdue: 4,
        firstName: "Amina",
      });

      await cancelRecall(
        {
          facilityId: facility.id,
          idempotencyKey: newIdempotencyKey(),
          recallId,
          reason: "Moved away",
          actor: { userId: "vitest" },
        },
        { database: ctx.db },
      );

      const afterCancel = await listRecalls(ctx.db, facility.id, { branchId });
      expect(afterCancel).toHaveLength(0);
    });
  });
});

describe("appointment history", () => {
  it("rejects a physical delete of a booking", async () => {
    await withFacility(async (facility, branchId) => {
      const patient = await registerTestPatient(facility.id);
      const booked = await scheduleAppointment(
        scheduleInput(facility.id, patient.patientId, branchId),
        { database: ctx.db },
      );

      await expect(
        ctx.db.execute(sql`DELETE FROM appointments WHERE id = ${booked.appointmentId}::uuid`),
      ).rejects.toMatchObject({
        cause: { message: expect.stringMatching(/cannot be hard-deleted/) },
      });
    });
  });
});
