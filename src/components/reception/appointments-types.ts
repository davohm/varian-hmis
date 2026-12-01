/** Shapes shared by the appointment API, its server queries and the client screens. */

export type AppointmentStatus =
  | "scheduled"
  | "confirmed"
  | "checked_in"
  | "completed"
  | "cancelled"
  | "no_show";

export type AppointmentSource = "walk_in" | "phone" | "online" | "referral" | "recall";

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

export interface SchedulePayload {
  appointments: AppointmentRow[];
  summary: ScheduleSummary;
}

export interface RecallPayload {
  recalls: RecallRow[];
  summary: ScheduleSummary;
}

export interface PatientOption {
  id: string;
  mrn: string;
  firstName: string;
  lastName: string;
  otherNames: string | null;
  phone: string | null;
  dob: string | null;
  sex: string;
}

export const STATUS_META: Record<
  AppointmentStatus,
  { label: string; monogram: string; className: string; dot: string }
> = {
  scheduled: {
    label: "Booked",
    monogram: "BK",
    className:
      "border-[var(--status-info)]/30 bg-[var(--status-info-background)] text-[var(--status-info-foreground)]",
    dot: "bg-[var(--status-info)]",
  },
  confirmed: {
    label: "Confirmed",
    monogram: "CF",
    className:
      "border-[var(--status-normal)]/30 bg-[var(--status-normal-background)] text-[var(--status-normal-foreground)]",
    dot: "bg-[var(--status-normal)]",
  },
  checked_in: {
    label: "Checked in",
    monogram: "IN",
    className:
      "border-[var(--status-warning)]/30 bg-[var(--status-warning-background)] text-[var(--status-warning-foreground)]",
    dot: "bg-[var(--status-warning)]",
  },
  completed: {
    label: "Completed",
    monogram: "OK",
    className:
      "border-[var(--status-normal)]/30 bg-[var(--status-normal-background)] text-[var(--status-normal-foreground)]",
    dot: "bg-[var(--status-normal)]",
  },
  cancelled: {
    label: "Cancelled",
    monogram: "CX",
    className: "border-border bg-muted text-muted-foreground",
    dot: "bg-muted-foreground",
  },
  no_show: {
    label: "No-show",
    monogram: "NS",
    className:
      "border-[var(--status-critical)]/30 bg-[var(--status-critical-background)] text-[var(--status-critical-foreground)]",
    dot: "bg-[var(--status-critical)]",
  },
};

export const RECALL_META: Record<RecallStatus, { label: string; className: string }> = {
  pending: {
    label: "Pending",
    className:
      "border-[var(--status-warning)]/30 bg-[var(--status-warning-background)] text-[var(--status-warning-foreground)]",
  },
  contacted: {
    label: "Contacted",
    className:
      "border-[var(--status-info)]/30 bg-[var(--status-info-background)] text-[var(--status-info-foreground)]",
  },
  booked: {
    label: "Booked",
    className:
      "border-[var(--status-normal)]/30 bg-[var(--status-normal-background)] text-[var(--status-normal-foreground)]",
  },
  completed: {
    label: "Completed",
    className: "border-border bg-muted text-muted-foreground",
  },
  cancelled: {
    label: "Cancelled",
    className: "border-border bg-muted text-muted-foreground",
  },
};

export const SOURCE_LABELS: Record<string, string> = {
  walk_in: "Walk-in",
  phone: "Phone",
  online: "Online",
  referral: "Referral",
  recall: "Recall",
};

export const DEPARTMENT_OPTIONS = [
  "Triage",
  "Doctor",
  "Laboratory",
  "Pharmacy",
  "Maternal health",
  "Immunisation",
  "Chronic care",
];

export const OPEN_APPOINTMENT_STATUSES: AppointmentStatus[] = ["scheduled", "confirmed"];

export function fullName(person: {
  firstName: string;
  otherNames?: string | null;
  lastName: string;
}): string {
  return [person.firstName, person.otherNames, person.lastName].filter(Boolean).join(" ");
}

export function initials(person: { firstName: string; lastName: string }): string {
  return `${person.firstName[0] ?? ""}${person.lastName[0] ?? ""}`.toUpperCase();
}

export function ageFromDob(dob: string | null): string | null {
  if (!dob) return null;
  const birth = new Date(`${dob.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(birth.getTime())) return null;
  const now = new Date();
  let years = now.getFullYear() - birth.getFullYear();
  const beforeBirthday =
    now.getMonth() < birth.getMonth() ||
    (now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate());
  if (beforeBirthday) years -= 1;
  return years >= 0 ? `${years}y` : null;
}

export function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${`${now.getMonth() + 1}`.padStart(2, "0")}-${`${now.getDate()}`.padStart(2, "0")}`;
}

export function shiftIsoDate(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00`);
  value.setDate(value.getDate() + days);
  return `${value.getFullYear()}-${`${value.getMonth() + 1}`.padStart(2, "0")}-${`${value.getDate()}`.padStart(2, "0")}`;
}

export function formatDayLabel(date: string): string {
  const value = new Date(`${date}T00:00:00`);
  if (Number.isNaN(value.getTime())) return date;
  return value.toLocaleDateString("en-KE", {
    weekday: "long",
    day: "2-digit",
    month: "long",
    year: "numeric",
  });
}

export function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(`${value.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-KE", { day: "2-digit", month: "short", year: "numeric" });
}

/**
 * Times render in the facility timezone so the server and the browser produce
 * the same string. A clinic in Nairobi always reads its own clock.
 */
export function formatTime(value: string | null, timeZone?: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleTimeString("en-KE", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    ...(timeZone ? { timeZone } : {}),
  });
}

export function formatDateTime(value: string | null, timeZone?: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-KE", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    ...(timeZone ? { timeZone } : {}),
  });
}

/** `datetime-local` inputs work in local wall-clock time, commands take ISO. */
export function toDateTimeLocal(iso: string | null): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => `${value}`.padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromDateTimeLocal(value: string): string {
  return new Date(value).toISOString();
}

export class AppointmentCommandError extends Error {
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(issues.length > 0 ? `${message}: ${issues.join("; ")}` : message);
    this.name = "AppointmentCommandError";
  }
}

async function readBody<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as {
    result?: T;
    error?: string;
    issues?: Array<{ message?: string; path?: Array<string | number> }>;
  } | null;
  if (!response.ok) {
    const issues = (body?.issues ?? [])
      .map((issue) =>
        issue.path && issue.path.length > 0
          ? `${issue.path.join(".")}: ${issue.message ?? "invalid"}`
          : (issue.message ?? "invalid"),
      )
      .filter(Boolean);
    throw new AppointmentCommandError(body?.error ?? `Request failed (${response.status})`, issues);
  }
  return body as T;
}

export async function postAppointmentCommand<T>(
  path: string,
  command: string,
  input: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-device-id": "reception-station" },
    body: JSON.stringify({ command, input: { idempotencyKey: crypto.randomUUID(), ...input } }),
  });
  const body = await readBody<{ result: T }>(response);
  return body.result;
}

export async function fetchSchedule(date: string): Promise<SchedulePayload> {
  const response = await fetch(`/api/appointments?date=${encodeURIComponent(date)}`, {
    cache: "no-store",
  });
  return readBody<SchedulePayload>(response);
}

export async function fetchRecalls(status = "open"): Promise<RecallPayload> {
  const response = await fetch(
    `/api/appointments/recalls?status=${encodeURIComponent(status)}`,
    { cache: "no-store" },
  );
  return readBody<RecallPayload>(response);
}

export async function searchPatients(term: string): Promise<PatientOption[]> {
  const response = await fetch(`/api/patients/search?q=${encodeURIComponent(term)}`, {
    cache: "no-store",
  });
  const body = await readBody<{ patients: PatientOption[] }>(response);
  return body.patients;
}
