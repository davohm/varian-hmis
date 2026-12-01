import { NextRequest, NextResponse } from "next/server";

import { APPOINTMENT_READ_ROLES } from "@/lib/navigation";
import { apiErrorResponse } from "@/server/auth/api-error";
import { requireApiFacility } from "@/server/auth/api-context";
import {
  cancelAppointment,
  checkInAppointment,
  confirmAppointment,
  markAppointmentNoShow,
  rescheduleAppointment,
  scheduleAppointment,
} from "@/server/commands/appointments";
import { db } from "@/server/db/client";
import {
  getFacilityDate,
  getScheduleSummary,
  listAppointments,
  type AppointmentStatus,
} from "@/server/queries/appointments";

import { handleAppointmentCommand } from "./_shared";

export const dynamic = "force-dynamic";

const STATUSES: AppointmentStatus[] = [
  "scheduled",
  "confirmed",
  "checked_in",
  "completed",
  "cancelled",
  "no_show",
];

function statusParam(value: string | null): AppointmentStatus | null {
  return value && (STATUSES as string[]).includes(value) ? (value as AppointmentStatus) : null;
}

function isoDate(value: string | null): string | null {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

const commands: Record<string, (input: Record<string, unknown>) => Promise<unknown>> = {
  scheduleAppointment: (input) =>
    scheduleAppointment(input as Parameters<typeof scheduleAppointment>[0]),
  rescheduleAppointment: (input) =>
    rescheduleAppointment(input as Parameters<typeof rescheduleAppointment>[0]),
  cancelAppointment: (input) =>
    cancelAppointment(input as Parameters<typeof cancelAppointment>[0]),
  confirmAppointment: (input) =>
    confirmAppointment(input as Parameters<typeof confirmAppointment>[0]),
  markAppointmentNoShow: (input) =>
    markAppointmentNoShow(input as Parameters<typeof markAppointmentNoShow>[0]),
  checkInAppointment: (input) =>
    checkInAppointment(input as Parameters<typeof checkInAppointment>[0]),
};

export async function GET(request: NextRequest) {
  try {
    const { facilityId, branchId } = await requireApiFacility(APPOINTMENT_READ_ROLES);
    const params = request.nextUrl.searchParams;
    const date = isoDate(params.get("date")) ?? (await getFacilityDate(db, facilityId));
    const branchFilter = params.get("branch") === "all" ? null : branchId;

    const [appointments, summary] = await Promise.all([
      listAppointments(db, facilityId, {
        date,
        branchId: branchFilter,
        status: statusParam(params.get("status")),
        patientId: params.get("patientId"),
      }),
      getScheduleSummary(db, facilityId, date, branchFilter),
    ]);

    return NextResponse.json({ appointments, summary });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  return handleAppointmentCommand(request, commands);
}
