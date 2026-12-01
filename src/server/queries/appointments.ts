import { sql } from "drizzle-orm";

import type { DbExecutor } from "@/server/numbering";

type QueryResult = { rows?: Array<Record<string, unknown>> };

function rowsFrom(result: unknown): Array<Record<string, unknown>> {
  return (result as QueryResult).rows ?? [];
}

function text(value: unknown): string {
  return value == null ? "" : String(value);
}

function nullableText(value: unknown): string | null {
  return value == null || String(value) === "" ? null : String(value);
}

/** pg may hand timestamps back as Date objects; JSON and the UI want ISO. */
function timestamp(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function number(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export type AppointmentStatus =
  | "scheduled"
  | "confirmed"
  | "checked_in"
  | "completed"
  | "cancelled"
  | "no_show";

export type RecallStatus = "pending" | "contacted" | "booked" | "completed" | "cancelled";

export interface AppointmentRow {
  id: string;
  timezone: string;
  appointmentNo: string;
  status: AppointmentStatus;
  source: string;
  scheduledFor: string;
  durationMinutes: number;
  department: string;
  patientId: string;
  mrn: string;
  firstName: string;
  lastName: string;
  otherNames: string | null;
  phone: string | null;
  dob: string | null;
  sex: string;
  reason: string | null;
  practitionerName: string | null;
  encounterId: string | null;
  encounterNo: string | null;
  checkedInAt: string | null;
}

export interface RecallRow {
  id: string;
  timezone: string;
  dueOn: string;
  reason: string;
  status: RecallStatus;
  department: string;
  patientId: string;
  mrn: string;
  firstName: string;
  lastName: string;
  otherNames: string | null;
  phone: string | null;
  dob: string | null;
  sex: string;
  appointmentId: string | null;
  appointmentNo: string | null;
  appointmentFor: string | null;
  lastContactedAt: string | null;
  daysOverdue: number;
}

export interface ScheduleSummary {
  date: string;
  total: number;
  waiting: number;
  checkedIn: number;
  completed: number;
  cancelled: number;
  noShow: number;
  recallsDue: number;
  recallsOverdue: number;
}

const APPOINTMENT_STATUSES: AppointmentStatus[] = [
  "scheduled",
  "confirmed",
  "checked_in",
  "completed",
  "cancelled",
  "no_show",
];

function appointmentStatus(value: unknown): AppointmentStatus {
  const candidate = text(value);
  return (APPOINTMENT_STATUSES as string[]).includes(candidate)
    ? (candidate as AppointmentStatus)
    : "scheduled";
}

const RECALL_STATUSES: RecallStatus[] = ["pending", "contacted", "booked", "completed", "cancelled"];

function recallStatus(value: unknown): RecallStatus {
  const candidate = text(value);
  return (RECALL_STATUSES as string[]).includes(candidate) ? (candidate as RecallStatus) : "pending";
}

/**
 * The facility's current calendar date. Day boundaries belong to the facility
 * timezone, never the server's, so a late-evening clinic day stays on one page.
 */
export async function getFacilityDate(db: DbExecutor, facilityId: string): Promise<string> {
  const result = await db.execute(sql`
    SELECT to_char((now() AT TIME ZONE timezone)::date, 'YYYY-MM-DD') AS today
    FROM facilities
    WHERE id = ${facilityId}::uuid
  `);
  return text(rowsFrom(result)[0]?.today) || new Date().toISOString().slice(0, 10);
}

export interface AppointmentFilters {
  date?: string;
  from?: string;
  to?: string;
  branchId?: string | null;
  patientId?: string | null;
  status?: AppointmentStatus | null;
  limit?: number;
}

/** Shared row mapper so single-record and list reads never drift. */
function mapAppointment(row: Record<string, unknown>): AppointmentRow {
  return {
    id: text(row.id),
    timezone: text(row.timezone) || "Africa/Nairobi",
    appointmentNo: text(row.appointment_no),
    status: appointmentStatus(row.status),
    source: text(row.source),
    scheduledFor: timestamp(row.scheduled_for) ?? "",
    durationMinutes: number(row.duration_minutes),
    department: text(row.department),
    patientId: text(row.patient_id),
    mrn: text(row.mrn),
    firstName: text(row.first_name),
    lastName: text(row.last_name),
    otherNames: nullableText(row.other_names),
    phone: nullableText(row.phone),
    dob: nullableText(row.dob),
    sex: text(row.sex),
    reason: nullableText(row.reason),
    practitionerName: nullableText(row.practitioner_name),
    encounterId: nullableText(row.encounter_id),
    encounterNo: nullableText(row.encounter_no),
    checkedInAt: timestamp(row.checked_in_at),
  };
}

export async function listAppointments(
  db: DbExecutor,
  facilityId: string,
  filters: AppointmentFilters = {},
): Promise<AppointmentRow[]> {
  const date = filters.date ?? null;
  const from = filters.from ?? null;
  const to = filters.to ?? null;

  const result = await db.execute(sql`
    SELECT a.id, a.appointment_no, a.status::text AS status, a.source::text AS source,
      a.scheduled_for, a.duration_minutes, a.department, a.patient_id, a.reason,
      a.encounter_id, a.checked_in_at, f.timezone AS timezone,
      p.mrn, p.first_name, p.last_name, p.other_names, p.phone, p.dob, p.sex::text AS sex,
      u.name AS practitioner_name, e.encounter_no
    FROM appointments a
    INNER JOIN facilities f ON f.id = a.facility_id
    INNER JOIN patients p ON p.id = a.patient_id AND p.facility_id = a.facility_id
    LEFT JOIN staff_profiles sp ON sp.id = a.practitioner_id
    LEFT JOIN "user" u ON u.id = sp.user_id
    LEFT JOIN encounters e ON e.id = a.encounter_id AND e.facility_id = a.facility_id
    WHERE a.facility_id = ${facilityId}::uuid
      AND (${date}::date IS NULL OR (a.scheduled_for AT TIME ZONE f.timezone)::date = ${date}::date)
      AND (${from}::timestamptz IS NULL OR a.scheduled_for >= ${from}::timestamptz)
      AND (${to}::timestamptz IS NULL OR a.scheduled_for < ${to}::timestamptz)
      AND (${filters.branchId ?? null}::uuid IS NULL OR a.branch_id = ${filters.branchId ?? null}::uuid)
      AND (${filters.status ?? null}::text IS NULL OR a.status::text = ${filters.status ?? null})
      AND (${filters.patientId ?? null}::uuid IS NULL OR a.patient_id = ${filters.patientId ?? null}::uuid)
    ORDER BY a.scheduled_for ASC, a.appointment_no ASC
    LIMIT ${filters.limit ?? 200}
  `);

  return rowsFrom(result).map(mapAppointment);
}

export async function getAppointment(
  db: DbExecutor,
  facilityId: string,
  appointmentId: string,
): Promise<AppointmentRow | null> {
  const result = await db.execute(sql`
    SELECT a.id, a.appointment_no, a.status::text AS status, a.source::text AS source,
      a.scheduled_for, a.duration_minutes, a.department, a.patient_id, a.reason,
      a.encounter_id, a.checked_in_at, f.timezone AS timezone,
      p.mrn, p.first_name, p.last_name, p.other_names, p.phone, p.dob, p.sex::text AS sex,
      u.name AS practitioner_name, e.encounter_no
    FROM appointments a
    INNER JOIN facilities f ON f.id = a.facility_id
    INNER JOIN patients p ON p.id = a.patient_id AND p.facility_id = a.facility_id
    LEFT JOIN staff_profiles sp ON sp.id = a.practitioner_id
    LEFT JOIN "user" u ON u.id = sp.user_id
    LEFT JOIN encounters e ON e.id = a.encounter_id AND e.facility_id = a.facility_id
    WHERE a.facility_id = ${facilityId}::uuid AND a.id = ${appointmentId}::uuid
    LIMIT 1
  `);
  const row = rowsFrom(result)[0];
  return row ? mapAppointment(row) : null;
}

export interface RecallFilters {
  branchId?: string | null;
  patientId?: string | null;
  statuses?: RecallStatus[];
  dueBefore?: string | null;
  dueAfter?: string | null;
  limit?: number;
}

const OPEN_RECALL_STATUSES: RecallStatus[] = ["pending", "contacted", "booked"];

export async function listRecalls(
  db: DbExecutor,
  facilityId: string,
  filters: RecallFilters = {},
): Promise<RecallRow[]> {
  const statuses = filters.statuses ?? OPEN_RECALL_STATUSES;
  const statusList = sql.join(
    statuses.map((status) => sql`${status}`),
    sql`, `,
  );
  const dueBefore = filters.dueBefore ?? null;
  const dueAfter = filters.dueAfter ?? null;
  const result = await db.execute(sql`
    SELECT r.id, r.due_on::text AS due_on, r.reason, r.status::text AS status, r.department,
      r.patient_id, r.appointment_id, r.last_contacted_at,
      f.timezone AS timezone, to_char((now() AT TIME ZONE f.timezone)::date, 'YYYY-MM-DD') AS today,
      p.mrn, p.first_name, p.last_name, p.other_names, p.phone, p.dob, p.sex::text AS sex,
      a.appointment_no, a.scheduled_for
    FROM patient_recalls r
    INNER JOIN facilities f ON f.id = r.facility_id
    INNER JOIN patients p ON p.id = r.patient_id AND p.facility_id = r.facility_id
    LEFT JOIN appointments a ON a.id = r.appointment_id AND a.facility_id = r.facility_id
    WHERE r.facility_id = ${facilityId}::uuid
      AND r.status::text IN (${statusList})
      AND (${filters.branchId ?? null}::uuid IS NULL OR r.branch_id = ${filters.branchId ?? null}::uuid)
      AND (${filters.patientId ?? null}::uuid IS NULL OR r.patient_id = ${filters.patientId ?? null}::uuid)
      AND (${dueBefore}::date IS NULL OR r.due_on <= ${dueBefore}::date)
      AND (${dueAfter}::date IS NULL OR r.due_on >= ${dueAfter}::date)
    ORDER BY r.due_on ASC, r.created_at ASC
    LIMIT ${filters.limit ?? 100}
  `);

  return rowsFrom(result).map((row) => {
    const dueOn = text(row.due_on);
    const facilityToday = text(row.today) || dueOn;
    const due = new Date(`${dueOn}T00:00:00Z`);
    const daysOverdue = Number.isNaN(due.getTime())
      ? 0
      : Math.max(
          0,
          Math.round(
            (new Date(`${facilityToday}T00:00:00Z`).getTime() - due.getTime()) /
              (24 * 60 * 60 * 1000),
          ),
        );

    return {
      id: text(row.id),
      timezone: text(row.timezone) || "Africa/Nairobi",
      dueOn,
      reason: text(row.reason),
      status: recallStatus(row.status),
      department: text(row.department),
      patientId: text(row.patient_id),
      mrn: text(row.mrn),
      firstName: text(row.first_name),
      lastName: text(row.last_name),
      otherNames: nullableText(row.other_names),
      phone: nullableText(row.phone),
      dob: nullableText(row.dob),
      sex: text(row.sex),
      appointmentId: nullableText(row.appointment_id),
      appointmentNo: nullableText(row.appointment_no),
      appointmentFor: timestamp(row.scheduled_for),
      lastContactedAt: timestamp(row.last_contacted_at),
      daysOverdue,
    };
  });
}

export async function getScheduleSummary(
  db: DbExecutor,
  facilityId: string,
  date: string,
  branchId?: string | null,
): Promise<ScheduleSummary> {
  const today = date;

  const appointmentResult = await db.execute(sql`
    SELECT
      count(*)::int AS total,
      count(*) FILTER (WHERE a.status IN ('scheduled', 'confirmed'))::int AS waiting,
      count(*) FILTER (WHERE a.status = 'checked_in')::int AS checked_in,
      count(*) FILTER (WHERE a.status = 'completed')::int AS completed,
      count(*) FILTER (WHERE a.status = 'cancelled')::int AS cancelled,
      count(*) FILTER (WHERE a.status = 'no_show')::int AS no_show
    FROM appointments a
    INNER JOIN facilities f ON f.id = a.facility_id
    WHERE a.facility_id = ${facilityId}::uuid
      AND (a.scheduled_for AT TIME ZONE f.timezone)::date = ${today}::date
      AND (${branchId ?? null}::uuid IS NULL OR a.branch_id = ${branchId ?? null}::uuid)
  `);
  const counts = rowsFrom(appointmentResult)[0] ?? {};

  const recallResult = await db.execute(sql`
    SELECT
      count(*) FILTER (WHERE due_on <= ${today}::date)::int AS due,
      count(*) FILTER (WHERE due_on < ${today}::date)::int AS overdue
    FROM patient_recalls
    WHERE facility_id = ${facilityId}::uuid
      AND status IN ('pending', 'contacted')
      AND (${branchId ?? null}::uuid IS NULL OR branch_id = ${branchId ?? null}::uuid)
  `);
  const recallCounts = rowsFrom(recallResult)[0] ?? {};

  return {
    date,
    total: number(counts.total),
    waiting: number(counts.waiting),
    checkedIn: number(counts.checked_in),
    completed: number(counts.completed),
    cancelled: number(counts.cancelled),
    noShow: number(counts.no_show),
    recallsDue: number(recallCounts.due),
    recallsOverdue: number(recallCounts.overdue),
  };
}
