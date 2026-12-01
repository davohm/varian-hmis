import { CalendarPlus } from "lucide-react";
import Link from "next/link";

import { AppointmentsWorkspace } from "@/components/reception/appointments-workspace";
import { Screen } from "@/components/shell/screen";
import { Button } from "@/components/ui/button";
import { APPOINTMENT_READ_ROLES, APPOINTMENT_WRITE_ROLES } from "@/lib/navigation";
import { requireScreen } from "@/server/auth/guards";
import { db } from "@/server/db/client";
import {
  getFacilityDate,
  getScheduleSummary,
  listAppointments,
} from "@/server/queries/appointments";

export default async function AppointmentsPage() {
  const staff = await requireScreen(APPOINTMENT_READ_ROLES);
  const date = await getFacilityDate(db, staff.facilityId);

  const [appointments, summary] = await Promise.all([
    listAppointments(db, staff.facilityId, { date, branchId: staff.branchId }),
    getScheduleSummary(db, staff.facilityId, date, staff.branchId),
  ]);

  return (
    <Screen
      title="Appointments"
      description="Book visits, move slots and check booked patients into the same queue walk-ins use."
      testId="screen-appointments"
      role={staff.role}
      actions={
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          render={<Link href="/reception/appointments/recalls" />}
        >
          <CalendarPlus aria-hidden="true" />
          Recalls
        </Button>
      }
    >
      <AppointmentsWorkspace
        initial={{ appointments, summary }}
        branchId={staff.branchId ?? ""}
        canWrite={
          staff.role !== null &&
          APPOINTMENT_WRITE_ROLES.includes(staff.role) &&
          Boolean(staff.branchId)
        }
      />
    </Screen>
  );
}
