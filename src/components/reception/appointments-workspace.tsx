"use client";

import {
  AlertCircle,
  CalendarClock,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Loader2,
  PhoneCall,
  Plus,
  RotateCw,
  UserCheck,
  UserX,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { BookingDialog, ReasonDialog } from "@/components/reception/appointment-dialogs";
import {
  ageFromDob,
  fetchSchedule,
  formatDayLabel,
  formatTime,
  fullName,
  initials,
  OPEN_APPOINTMENT_STATUSES,
  shiftIsoDate,
  SOURCE_LABELS,
  STATUS_META,
  type AppointmentRow,
  type AppointmentStatus,
  type SchedulePayload,
} from "@/components/reception/appointments-types";
import { useAppointmentCommand } from "@/components/reception/use-appointment-command";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const STATUS_FILTERS: Array<{ value: AppointmentStatus | "all"; label: string }> = [
  { value: "all", label: "All statuses" },
  { value: "scheduled", label: "Booked" },
  { value: "checked_in", label: "Checked in" },
  { value: "completed", label: "Completed" },
  { value: "no_show", label: "No-show" },
  { value: "cancelled", label: "Cancelled" },
];

function Metric({
  label,
  value,
  hint,
  tone = "default",
}: {
  label: string;
  value: number;
  hint?: string;
  tone?: "default" | "info" | "warning" | "done" | "critical";
}) {
  const toneClass = {
    default: "text-foreground",
    info: "text-[var(--status-info-foreground)]",
    warning: "text-[var(--status-warning-foreground)]",
    done: "text-[var(--status-normal-foreground)]",
    critical: "text-[var(--status-critical-foreground)]",
  }[tone];

  return (
    <div className="rounded-lg border border-border bg-card px-4 py-3">
      <p className="text-[11px] font-medium tracking-[0.12em] text-muted-foreground uppercase">
        {label}
      </p>
      <p className={cn("mt-1 text-2xl font-semibold tabular-nums tracking-tight", toneClass)}>
        {value}
      </p>
      {hint ? <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function AppointmentsWorkspace({
  initial,
  branchId,
  canWrite,
}: {
  initial: SchedulePayload;
  branchId: string;
  canWrite: boolean;
}) {
  const [date, setDate] = useState(initial.summary.date);
  const [status, setStatus] = useState<AppointmentStatus | "all">("all");
  const [data, setData] = useState<SchedulePayload>(initial);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [now, setNow] = useState<number | null>(null);

  const [bookingOpen, setBookingOpen] = useState(false);
  const [rescheduleTarget, setRescheduleTarget] = useState<AppointmentRow | null>(null);
  const [cancelTarget, setCancelTarget] = useState<AppointmentRow | null>(null);
  const [noShowTarget, setNoShowTarget] = useState<AppointmentRow | null>(null);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 60_000);
    return () => clearInterval(timer);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const payload = await fetchSchedule(date);
      setData(payload);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Could not load the schedule");
    } finally {
      setLoading(false);
    }
  }, [date]);

  // Skip the first run: the server already rendered this day. Every later date
  // change, including coming back to the original day, must reload.
  const firstDateRender = useRef(true);
  useEffect(() => {
    if (firstDateRender.current) {
      firstDateRender.current = false;
      return;
    }
    void refresh();
  }, [date, refresh]);

  const { busy, run } = useAppointmentCommand("/api/appointments", refresh);

  const rows = status === "all" ? data.appointments : data.appointments.filter((row) => row.status === status);
  const summary = data.summary;

  const confirmBooking = async (row: AppointmentRow) => {
    await run(
      "confirmAppointment",
      { appointmentId: row.id },
      `${fullName(row)} confirmed for ${formatTime(row.scheduledFor, row.timezone)}`,
    );
  };

  const checkIn = async (row: AppointmentRow) => {
    await run(
      "checkInAppointment",
      { appointmentId: row.id },
      `${fullName(row)} checked in and added to the queue`,
    );
  };

  const cancelAppointment = async (reason: string) => {
    if (!cancelTarget) return false;
    const done = await run(
      "cancelAppointment",
      { appointmentId: cancelTarget.id, reason },
      `Appointment ${cancelTarget.appointmentNo} cancelled`,
    );
    return done !== null;
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label="Previous day"
            onClick={() => setDate((current) => shiftIsoDate(current, -1))}
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <Input
            type="date"
            aria-label="Schedule date"
            className="h-8 w-[10.5rem]"
            value={date}
            onChange={(event) => {
              if (event.target.value) setDate(event.target.value);
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label="Next day"
            onClick={() => setDate((current) => shiftIsoDate(current, 1))}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setDate(initial.summary.date)}
            disabled={date === initial.summary.date}
          >
            Today
          </Button>
          <span className="ml-1 hidden text-sm text-muted-foreground md:inline">
            {formatDayLabel(date)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by status"
            className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            value={status}
            onChange={(event) => setStatus(event.target.value as AppointmentStatus | "all")}
          >
            {STATUS_FILTERS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={loading}>
            {loading ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <RotateCw aria-hidden="true" />
            )}
            Refresh
          </Button>
          {canWrite ? (
            <Button type="button" size="sm" onClick={() => setBookingOpen(true)}>
              <Plus aria-hidden="true" />
              Book appointment
            </Button>
          ) : null}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Metric label="Booked" value={summary.total} hint="On this day" />
        <Metric label="Waiting" value={summary.waiting} hint="Not yet checked in" tone="info" />
        <Metric label="Checked in" value={summary.checkedIn} hint="In the clinic" tone="warning" />
        <Metric label="Completed" value={summary.completed} hint="Seen" tone="done" />
        <Metric label="No-shows" value={summary.noShow} hint="Did not attend" tone="critical" />
        <Metric
          label="Recalls due"
          value={summary.recallsDue}
          hint={summary.recallsOverdue > 0 ? `${summary.recallsOverdue} overdue` : "On or before today"}
          tone={summary.recallsOverdue > 0 ? "critical" : "default"}
        />
      </div>

      {summary.recallsDue > 0 ? (
        <div className="flex flex-col gap-3 rounded-lg border border-[var(--status-info)]/25 bg-[var(--status-info-background)]/50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5">
            <PhoneCall
              className="mt-0.5 size-4 shrink-0 text-[var(--status-info)]"
              aria-hidden="true"
            />
            <div>
              <p className="text-sm font-medium text-foreground">
                {summary.recallsDue} patient{summary.recallsDue === 1 ? "" : "s"} due for recall
                {summary.recallsOverdue > 0 ? ` · ${summary.recallsOverdue} overdue` : ""}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Call them, note the outcome and book a slot while you are on the phone.
              </p>
            </div>
          </div>
          <Button variant="outline" size="sm" nativeButton={false} render={<Link href="/reception/appointments/recalls" />}>
            Work the recall list
          </Button>
        </div>
      ) : null}

      {loadError ? (
        <div
          role="alert"
          className="flex flex-col items-start gap-3 rounded-lg border border-[var(--status-critical)]/25 bg-[var(--status-critical-background)]/50 p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 size-4 shrink-0 text-[var(--status-critical)]" aria-hidden="true" />
            <div>
              <p className="text-sm font-medium">Schedule unavailable</p>
              <p className="mt-0.5 text-sm text-muted-foreground">{loadError}</p>
            </div>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => void refresh()}>
            <RotateCw aria-hidden="true" />
            Try again
          </Button>
        </div>
      ) : null}

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex items-center justify-between gap-3 border-b border-border/80 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold">Appointment book</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {rows.length} {rows.length === 1 ? "appointment" : "appointments"}
              {status === "all" ? "" : ` · ${STATUS_META[status].label.toLowerCase()}`}
            </p>
          </div>
          {loading ? (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite">
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              Updating
            </span>
          ) : null}
        </div>

        {loading && data.appointments.length === 0 ? (
          <div className="space-y-2 p-4">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : rows.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={CalendarDays}
              title={status === "all" ? "Nothing booked for this day" : "No appointments match"}
              description={
                status === "all"
                  ? "Book the next visit, or move the date to see another day. Walk-ins still check in from the front desk."
                  : "Clear the status filter to see the whole day, or book a new appointment."
              }
              action={
                canWrite ? (
                  <Button type="button" size="sm" onClick={() => setBookingOpen(true)}>
                    <Plus aria-hidden="true" />
                    Book appointment
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <ul className="divide-y divide-border/70">
            {rows.map((row) => {
              const meta = STATUS_META[row.status];
              const age = ageFromDob(row.dob);
              const canAct = canWrite && OPEN_APPOINTMENT_STATUSES.includes(row.status);
              const noShowAllowed =
                canAct && now !== null && new Date(row.scheduledFor).getTime() <= now;
              const checkingIn = busy;

              return (
                <li key={row.id} className="px-4 py-3">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="w-14 shrink-0 text-right">
                        <p className="font-mono text-sm font-semibold tabular-nums">
                          {formatTime(row.scheduledFor, row.timezone)}
                        </p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          {row.durationMinutes} min
                        </p>
                      </div>
                      <span
                        className="grid size-9 shrink-0 place-items-center rounded-full bg-secondary text-xs font-semibold text-primary"
                        aria-hidden="true"
                      >
                        {initials(row)}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground">
                          {fullName(row)}
                        </p>
                        <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                          <span className="font-mono">{row.mrn}</span>
                          {row.sex ? <span>{row.sex}</span> : null}
                          {age ? <span>{age}</span> : null}
                          {row.phone ? <span>{row.phone}</span> : null}
                          <span>{row.department}</span>
                          <span>{SOURCE_LABELS[row.source] ?? row.source}</span>
                          {row.practitionerName ? <span>{row.practitionerName}</span> : null}
                        </p>
                        <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">
                          {row.reason ? <span>{row.reason}</span> : <span>No reason recorded</span>}
                          {row.encounterNo ? (
                            <span className="ml-2 font-mono text-[11px]">· {row.encounterNo}</span>
                          ) : null}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                      <Badge className={cn("gap-1.5 border font-medium", meta.className)}>
                        <span className={cn("size-1.5 rounded-full", meta.dot)} aria-hidden="true" />
                        {meta.label}
                      </Badge>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {row.appointmentNo}
                      </span>

                      {canAct ? (
                        <div className="flex items-center gap-1.5">
                          {row.status === "scheduled" ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="icon-sm"
                              aria-label={`Confirm appointment for ${fullName(row)}`}
                              title="Confirm the patient is coming"
                              onClick={() => void confirmBooking(row)}
                              disabled={checkingIn}
                            >
                              <Check aria-hidden="true" />
                            </Button>
                          ) : null}
                          <Button type="button" size="sm" onClick={() => void checkIn(row)} disabled={checkingIn}>
                            <UserCheck aria-hidden="true" />
                            Check in
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon-sm"
                            aria-label={`Reschedule appointment for ${fullName(row)}`}
                            onClick={() => setRescheduleTarget(row)}
                            disabled={checkingIn}
                          >
                            <CalendarClock aria-hidden="true" />
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon-sm"
                            aria-label={`Mark ${fullName(row)} as a no-show`}
                            onClick={() => setNoShowTarget(row)}
                            disabled={checkingIn || !noShowAllowed}
                            title={
                              noShowAllowed
                                ? "Mark no-show"
                                : "Available after the appointment start time"
                            }
                          >
                            <UserX aria-hidden="true" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Cancel appointment for ${fullName(row)}`}
                            onClick={() => setCancelTarget(row)}
                            disabled={checkingIn}
                          >
                            <XCircle aria-hidden="true" />
                          </Button>
                        </div>
                      ) : row.status === "checked_in" ? (
                        <Button
                          variant="outline"
                          size="sm"
                          nativeButton={false}
                          render={<Link href="/reception/queue" />}
                        >
                          <Clock3 aria-hidden="true" />
                          Open queue
                        </Button>
                      ) : row.status === "completed" ? (
                        <span className="flex items-center gap-1 text-xs text-muted-foreground">
                          <CheckCircle2 className="size-3.5" aria-hidden="true" />
                          Seen
                        </span>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <BookingDialog
        open={bookingOpen}
        onClose={() => setBookingOpen(false)}
        onSaved={refresh}
        branchId={branchId}
        defaultDate={date}
      />

      <BookingDialog
        open={rescheduleTarget !== null}
        onClose={() => setRescheduleTarget(null)}
        onSaved={refresh}
        branchId={branchId}
        defaultDate={date}
        appointment={rescheduleTarget}
      />

      <ReasonDialog
        open={cancelTarget !== null}
        onClose={() => setCancelTarget(null)}
        onConfirm={cancelAppointment}
        busy={busy}
        title={`Cancel ${cancelTarget?.appointmentNo ?? "appointment"}`}
        description="Cancelling keeps the record and the audit trail. Use it when the patient will not attend this slot."
        confirmLabel="Cancel appointment"
      />

      <ReasonDialog
        open={noShowTarget !== null}
        onClose={() => setNoShowTarget(null)}
        onConfirm={async (reason) => {
          if (!noShowTarget) return false;
          return (await run(
            "markAppointmentNoShow",
            { appointmentId: noShowTarget.id, reason },
            `${fullName(noShowTarget)} marked as a no-show`,
          )) !== null;
        }}
        busy={busy}
        title={`Mark ${noShowTarget ? fullName(noShowTarget) : "patient"} as no-show`}
        description="No-shows stay on the record so recall follow-up and attendance patterns remain visible."
        confirmLabel="Mark no-show"
      />
    </div>
  );
}
