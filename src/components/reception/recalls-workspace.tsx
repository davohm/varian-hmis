"use client";

import {
  AlertCircle,
  CalendarClock,
  CalendarPlus,
  CheckCircle2,
  ChevronRight,
  Loader2,
  PhoneCall,
  Plus,
  RotateCw,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { BookingDialog, NewRecallDialog, ReasonDialog } from "@/components/reception/appointment-dialogs";
import {
  ageFromDob,
  fetchRecalls,
  formatDate,
  formatDateTime,
  fullName,
  initials,
  RECALL_META,
  type RecallPayload,
  type RecallRow,
} from "@/components/reception/appointments-types";
import { useAppointmentCommand } from "@/components/reception/use-appointment-command";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

type RecallFilter = "open" | "completed" | "cancelled" | "all";

const FILTERS: Array<{ value: RecallFilter; label: string }> = [
  { value: "open", label: "Open recalls" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
  { value: "all", label: "All recalls" },
];

const STATUS_PARAM: Record<RecallFilter, string> = {
  open: "open",
  completed: "completed",
  cancelled: "cancelled",
  all: "pending,contacted,booked,completed,cancelled",
};

export function RecallsWorkspace({
  initial,
  branchId,
  canWrite,
}: {
  initial: RecallPayload;
  branchId: string;
  canWrite: boolean;
}) {
  const [filter, setFilter] = useState<RecallFilter>("open");
  const [data, setData] = useState<RecallPayload>(initial);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [newOpen, setNewOpen] = useState(false);
  const [bookTarget, setBookTarget] = useState<RecallRow | null>(null);
  const [contactTarget, setContactTarget] = useState<RecallRow | null>(null);
  const [cancelTarget, setCancelTarget] = useState<RecallRow | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setData(await fetchRecalls(STATUS_PARAM[filter]));
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Could not load the recall list");
    } finally {
      setLoading(false);
    }
  }, [filter]);

  const firstFilterRender = useRef(true);
  useEffect(() => {
    if (firstFilterRender.current) {
      firstFilterRender.current = false;
      return;
    }
    void refresh();
  }, [filter, refresh]);

  const { busy, run } = useAppointmentCommand("/api/appointments/recalls", refresh);

  const facilityToday = data.summary.date;
  const rows = data.recalls;
  const pending = rows.filter((row) => row.status === "pending" || row.status === "contacted");
  const overdue = pending.filter((row) => row.daysOverdue > 0);

  const logContact = async (notes: string) => {
    if (!contactTarget) return false;
    return (
      (await run(
        "contactRecall",
        { recallId: contactTarget.id, notes },
        `Contact logged for ${fullName(contactTarget)}`,
      )) !== null
    );
  };

  const completeRecall = async (row: RecallRow) => {
    await run(
      "completeRecall",
      { recallId: row.id },
      `${fullName(row)} recall completed`,
    );
  };

  const cancelRecall = async (reason: string) => {
    if (!cancelTarget) return false;
    return (
      (await run(
        "cancelRecall",
        { recallId: cancelTarget.id, reason },
        `Recall cancelled for ${fullName(cancelTarget)}`,
      )) !== null
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Filter recalls"
            className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            value={filter}
            onChange={(event) => setFilter(event.target.value as RecallFilter)}
          >
            {FILTERS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <p className="text-sm text-muted-foreground">
            <span className="font-medium text-foreground">{pending.length}</span> to call
            {overdue.length > 0 ? (
              <>
                {" · "}
                <span className="font-medium text-[var(--status-critical-foreground)]">
                  {overdue.length} overdue
                </span>
              </>
            ) : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" nativeButton={false} render={<Link href="/reception/appointments" />}>
            <CalendarClock aria-hidden="true" />
            Today’s book
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={loading}>
            {loading ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <RotateCw aria-hidden="true" />
            )}
            Refresh
          </Button>
          {canWrite ? (
            <Button type="button" size="sm" onClick={() => setNewOpen(true)}>
              <Plus aria-hidden="true" />
              Add recall
            </Button>
          ) : null}
        </div>
      </div>

      {loadError ? (
        <div
          role="alert"
          className="flex flex-col items-start gap-3 rounded-lg border border-[var(--status-critical)]/25 bg-[var(--status-critical-background)]/50 p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 size-4 shrink-0 text-[var(--status-critical)]" aria-hidden="true" />
            <div>
              <p className="text-sm font-medium">Recall list unavailable</p>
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
            <h2 className="text-sm font-semibold">Recall worklist</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Patients due on or before {formatDate(facilityToday)} are shown first. Log each call, then
              book the visit while the patient is on the line.
            </p>
          </div>
          {loading ? (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite">
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              Updating
            </span>
          ) : null}
        </div>

        {loading && rows.length === 0 ? (
          <div className="space-y-2 p-4">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : rows.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={PhoneCall}
              title={filter === "open" ? "No one is waiting for a call" : "No recalls here"}
              description={
                filter === "open"
                  ? "Every open recall has been handled. Add one when a clinician asks a patient to come back."
                  : "Switch the filter to open recalls, or add a new recall for a patient who must return."
              }
              action={
                canWrite ? (
                  <Button type="button" size="sm" onClick={() => setNewOpen(true)}>
                    <Plus aria-hidden="true" />
                    Add recall
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <ul className="divide-y divide-border/70">
            {rows.map((row) => {
              const meta = RECALL_META[row.status];
              const age = ageFromDob(row.dob);
              const canWork = canWrite && (row.status === "pending" || row.status === "contacted");
              const canComplete = canWrite && row.status !== "completed" && row.status !== "cancelled";
              const canCancel = canWrite && row.status !== "cancelled" && row.status !== "completed";

              return (
                <li key={row.id} className="px-4 py-3">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="w-24 shrink-0">
                        <p
                          className={cn(
                            "text-xs font-medium tabular-nums",
                            row.daysOverdue > 0 && canWork
                              ? "text-[var(--status-critical-foreground)]"
                              : "text-foreground",
                          )}
                        >
                          Due {formatDate(row.dueOn)}
                        </p>
                        {row.daysOverdue > 0 && canWork ? (
                          <p className="mt-0.5 text-[11px] font-medium text-[var(--status-critical)]">
                            {row.daysOverdue} day{row.daysOverdue === 1 ? "" : "s"} overdue
                          </p>
                        ) : (
                          <p className="mt-0.5 text-[11px] text-muted-foreground">{row.department}</p>
                        )}
                      </div>
                      <span
                        className="grid size-9 shrink-0 place-items-center rounded-full bg-secondary text-xs font-semibold text-primary"
                        aria-hidden="true"
                      >
                        {initials(row)}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground">{fullName(row)}</p>
                        <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                          <span className="font-mono">{row.mrn}</span>
                          {row.sex ? <span>{row.sex}</span> : null}
                          {age ? <span>{age}</span> : null}
                          {row.phone ? <span>{row.phone}</span> : <span>No phone on file</span>}
                        </p>
                        <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">{row.reason}</p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          {row.appointmentId
                            ? `Booked ${formatDateTime(row.appointmentFor, row.timezone)} · ${row.appointmentNo ?? ""}`
                            : row.lastContactedAt
                              ? `Last contacted ${formatDateTime(row.lastContactedAt, row.timezone)}`
                              : "Not contacted yet"}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                      <Badge className={cn("border font-medium", meta.className)}>{meta.label}</Badge>

                      {row.appointmentId ? (
                        <Button
                          variant="outline"
                          size="sm"
                          nativeButton={false}
                          render={<Link href="/reception/appointments" />}
                        >
                          <ChevronRight aria-hidden="true" />
                          View booking
                        </Button>
                      ) : null}

                      {canWork ? (
                        <>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setContactTarget(row)}
                            disabled={busy}
                          >
                            <PhoneCall aria-hidden="true" />
                            Log call
                          </Button>
                          {row.status !== "booked" ? (
                            <Button type="button" size="sm" onClick={() => setBookTarget(row)} disabled={busy}>
                              <CalendarPlus aria-hidden="true" />
                              Book
                            </Button>
                          ) : null}
                        </>
                      ) : null}

                      {canComplete && row.status === "booked" ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => void completeRecall(row)}
                          disabled={busy}
                        >
                          <CheckCircle2 aria-hidden="true" />
                          Mark seen
                        </Button>
                      ) : null}

                      {canCancel ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Cancel recall for ${fullName(row)}`}
                          onClick={() => setCancelTarget(row)}
                          disabled={busy}
                        >
                          <XCircle aria-hidden="true" />
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <NewRecallDialog
        open={newOpen}
        onClose={() => setNewOpen(false)}
        onSaved={refresh}
        branchId={branchId}
        defaultDate={facilityToday}
      />

      <BookingDialog
        open={bookTarget !== null}
        onClose={() => setBookTarget(null)}
        onSaved={refresh}
        branchId={branchId}
        defaultDate={facilityToday}
        recall={bookTarget}
      />

      <ReasonDialog
        open={contactTarget !== null}
        onClose={() => setContactTarget(null)}
        onConfirm={logContact}
        busy={busy}
        tone="default"
        title={`Call ${contactTarget ? fullName(contactTarget) : "patient"}`}
        description="Record what happened on the call. It is appended to the recall notes with the time and your account."
        confirmLabel="Log contact"
      />

      <ReasonDialog
        open={cancelTarget !== null}
        onClose={() => setCancelTarget(null)}
        onConfirm={cancelRecall}
        busy={busy}
        title={`Cancel recall for ${cancelTarget ? fullName(cancelTarget) : "patient"}`}
        description="The recall stays in history. A linked future appointment is cancelled with it."
        confirmLabel="Cancel recall"
      />
    </div>
  );
}
