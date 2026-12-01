import { NextRequest, NextResponse } from "next/server";

import { APPOINTMENT_READ_ROLES } from "@/lib/navigation";
import { apiErrorResponse } from "@/server/auth/api-error";
import { requireApiFacility } from "@/server/auth/api-context";
import {
  bookRecall,
  cancelRecall,
  completeRecall,
  contactRecall,
  createRecall,
} from "@/server/commands/appointments";
import { db } from "@/server/db/client";
import {
  getFacilityDate,
  getScheduleSummary,
  listRecalls,
  type RecallStatus,
} from "@/server/queries/appointments";

import { handleAppointmentCommand } from "../_shared";

export const dynamic = "force-dynamic";

const OPEN_STATUSES: RecallStatus[] = ["pending", "contacted", "booked"];

function statusesParam(value: string | null): RecallStatus[] {
  if (!value || value === "open") return OPEN_STATUSES;
  const requested = value
    .split(",")
    .map((item) => item.trim())
    .filter((item): item is RecallStatus =>
      ["pending", "contacted", "booked", "completed", "cancelled"].includes(item),
    );
  return requested.length > 0 ? requested : OPEN_STATUSES;
}

const commands: Record<string, (input: Record<string, unknown>) => Promise<unknown>> = {
  createRecall: (input) => createRecall(input as Parameters<typeof createRecall>[0]),
  contactRecall: (input) => contactRecall(input as Parameters<typeof contactRecall>[0]),
  bookRecall: (input) => bookRecall(input as Parameters<typeof bookRecall>[0]),
  cancelRecall: (input) => cancelRecall(input as Parameters<typeof cancelRecall>[0]),
  completeRecall: (input) => completeRecall(input as Parameters<typeof completeRecall>[0]),
};

export async function GET(request: NextRequest) {
  try {
    const { facilityId, branchId } = await requireApiFacility(APPOINTMENT_READ_ROLES);
    const params = request.nextUrl.searchParams;
    const branchFilter = params.get("branch") === "all" ? null : branchId;
    const today = await getFacilityDate(db, facilityId);

    const [recalls, summary] = await Promise.all([
      listRecalls(db, facilityId, {
        branchId: branchFilter,
        statuses: statusesParam(params.get("status")),
        dueBefore: params.get("due") === "today" ? today : null,
        patientId: params.get("patientId"),
      }),
      getScheduleSummary(db, facilityId, today, branchFilter),
    ]);

    return NextResponse.json({ recalls, summary });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  return handleAppointmentCommand(request, commands);
}
