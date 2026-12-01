import { CalendarDays } from "lucide-react";
import Link from "next/link";

import { RecallsWorkspace } from "@/components/reception/recalls-workspace";
import { Screen } from "@/components/shell/screen";
import { Button } from "@/components/ui/button";
import { APPOINTMENT_READ_ROLES, APPOINTMENT_WRITE_ROLES } from "@/lib/navigation";
import { requireScreen } from "@/server/auth/guards";
import { db } from "@/server/db/client";
import {
  getFacilityDate,
  getScheduleSummary,
  listRecalls,
} from "@/server/queries/appointments";

export default async function RecallsPage() {
  const staff = await requireScreen(APPOINTMENT_READ_ROLES);
  const today = await getFacilityDate(db, staff.facilityId);

  const [recalls, summary] = await Promise.all([
    listRecalls(db, staff.facilityId, { branchId: staff.branchId }),
    getScheduleSummary(db, staff.facilityId, today, staff.branchId),
  ]);

  return (
    <Screen
      title="Recalls"
      description="Call patients who must return, log the outcome and book the next slot without leaving the list."
      testId="screen-recalls"
      role={staff.role}
      actions={
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          render={<Link href="/reception/appointments" />}
        >
          <CalendarDays aria-hidden="true" />
          Appointment book
        </Button>
      }
    >
      <RecallsWorkspace
        initial={{ recalls, summary }}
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
