import { sql } from "drizzle-orm";

import type { DbExecutor } from "@/server/numbering";

type QueryResult = { rows?: Array<Record<string, unknown>> };

function rowsFrom(result: unknown): Array<Record<string, unknown>> {
  return (result as QueryResult).rows ?? [];
}

function text(value: unknown): string {
  return value == null ? "" : String(value);
}

function textArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

export interface QueueRow {
  id: string;
  encounterId: string;
  patientId: string;
  mrn: string;
  firstName: string;
  lastName: string;
  encounterNo: string;
  department: string;
  priority: "red" | "yellow" | "green" | "normal";
  status: "waiting" | "called" | "in_service" | "done" | "cancelled";
  queuedAt: string;
  roomId: string | null;
  roomName: string | null;
  sex: "male" | "female" | "other";
  dob: string | null;
  allergies: string[];
  payerType: "cash" | "sha" | "insurance";
}

/** Queue order is clinical priority first, then arrival time. */
export async function getActiveQueue(
  db: DbExecutor,
  facilityId: string,
  department = "Triage",
): Promise<QueueRow[]> {
  const result = await db.execute(sql`
    SELECT q.id, q.encounter_id, q.patient_id, q.department, q.priority, q.status,
      q.queued_at, q.room_id, r.name AS room_name,
      p.mrn, p.first_name, p.last_name, p.sex, p.dob, p.allergies,
      e.encounter_no, e.payer_type
    FROM queue_entries q
    INNER JOIN patients p ON p.id = q.patient_id AND p.facility_id = q.facility_id
    INNER JOIN encounters e ON e.id = q.encounter_id AND e.facility_id = q.facility_id
    LEFT JOIN rooms r ON r.id = q.room_id AND r.facility_id = q.facility_id
    WHERE q.facility_id = ${facilityId}::uuid
      AND q.department = ${department}
      AND q.status IN ('waiting', 'called', 'in_service')
    ORDER BY
      CASE q.priority WHEN 'red' THEN 0 WHEN 'yellow' THEN 1 WHEN 'green' THEN 2 ELSE 3 END,
      q.queued_at ASC
  `);

  return rowsFrom(result).map((row) => ({
    id: text(row.id),
    encounterId: text(row.encounter_id),
    patientId: text(row.patient_id),
    mrn: text(row.mrn),
    firstName: text(row.first_name),
    lastName: text(row.last_name),
    encounterNo: text(row.encounter_no),
    department: text(row.department),
    priority: (["red", "yellow", "green", "normal"].includes(text(row.priority))
      ? text(row.priority)
      : "normal") as QueueRow["priority"],
    status: (["waiting", "called", "in_service", "done", "cancelled"].includes(text(row.status))
      ? text(row.status)
      : "waiting") as QueueRow["status"],
    queuedAt: text(row.queued_at),
    roomId: row.room_id == null ? null : text(row.room_id),
    roomName: row.room_name == null || text(row.room_name) === "" ? null : text(row.room_name),
    sex: (["male", "female", "other"].includes(text(row.sex))
      ? text(row.sex)
      : "other") as QueueRow["sex"],
    dob: row.dob == null ? null : text(row.dob),
    allergies: textArray(row.allergies),
    payerType: (["cash", "sha", "insurance"].includes(text(row.payer_type))
      ? text(row.payer_type)
      : "cash") as QueueRow["payerType"],
  }));
}
