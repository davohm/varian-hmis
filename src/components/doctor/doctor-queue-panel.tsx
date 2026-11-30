"use client";

import {
  AlertCircle,
  MapPin,
  RefreshCw,
  Search,
  Stethoscope,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export interface DoctorQueueEntry {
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

const PRIORITY_META: Record<
  DoctorQueueEntry["priority"],
  { label: string; bar: string; badge: string }
> = {
  red: {
    label: "Emergency",
    bar: "border-l-[var(--status-critical)]",
    badge: "border-[var(--status-critical)] bg-[var(--status-critical-background)] text-[var(--status-critical-foreground)]",
  },
  yellow: {
    label: "Priority",
    bar: "border-l-[var(--status-warning)]",
    badge: "border-[var(--status-warning)] bg-[var(--status-warning-background)] text-[var(--status-warning-foreground)]",
  },
  green: {
    label: "Fast track",
    bar: "border-l-[var(--status-normal)]",
    badge: "border-[var(--status-normal)] bg-[var(--status-normal-background)] text-[var(--status-normal-foreground)]",
  },
  normal: {
    label: "Normal",
    bar: "border-l-border",
    badge: "border-border bg-secondary text-secondary-foreground",
  },
};

export const DOCTOR_STATUS_META: Record<
  DoctorQueueEntry["status"],
  { label: string; badge: string }
> = {
  waiting: { label: "Waiting", badge: "border-border bg-secondary text-secondary-foreground" },
  called: {
    label: "Called",
    badge: "border-[var(--status-info)] bg-[var(--status-info-background)] text-[var(--status-info-foreground)]",
  },
  in_service: {
    label: "In care",
    badge: "border-[var(--status-normal)] bg-[var(--status-normal-background)] text-[var(--status-normal-foreground)]",
  },
  done: { label: "Done", badge: "border-border bg-muted text-muted-foreground" },
  cancelled: {
    label: "Cancelled",
    badge: "border-[var(--status-critical)] bg-[var(--status-critical-background)] text-[var(--status-critical-foreground)]",
  },
};

const SELECT_CLASS =
  "h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60";

type StatusFilter = "all" | "waiting" | "called" | "in_service";
type PriorityFilter = "all" | DoctorQueueEntry["priority"];

function initials(entry: DoctorQueueEntry): string {
  return `${entry.firstName[0] ?? ""}${entry.lastName[0] ?? ""}`.toUpperCase();
}

export function waitTime(queuedAt: string, now: number | null): string {
  if (now == null) return "—";
  const started = Date.parse(queuedAt);
  if (!Number.isFinite(started)) return "—";
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function useClock(intervalMs: number): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function DoctorQueuePanel({
  entries,
  loading,
  refreshing,
  error,
  live,
  selectedId,
  onRefresh,
  onReconnect,
  onSelect,
}: {
  entries: DoctorQueueEntry[];
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  live: boolean;
  selectedId: string | null;
  onRefresh: () => void;
  onReconnect: () => void;
  onSelect: (entry: DoctorQueueEntry) => void;
}) {
  const now = useClock(1_000);
  const [query, setQuery] = useState("");
  const [priorityFilter, setPriorityFilter] = useState<PriorityFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (
        term &&
        !`${entry.firstName} ${entry.lastName} ${entry.mrn} ${entry.encounterNo}`
          .toLowerCase()
          .includes(term)
      ) {
        return false;
      }
      if (priorityFilter !== "all" && entry.priority !== priorityFilter) return false;
      if (statusFilter !== "all" && entry.status !== statusFilter) return false;
      return true;
    });
  }, [entries, query, priorityFilter, statusFilter]);

  const hasFilters = query.trim().length > 0 || priorityFilter !== "all" || statusFilter !== "all";

  function clearFilters() {
    setQuery("");
    setPriorityFilter("all");
    setStatusFilter("all");
  }

  return (
    <section
      data-testid="doctor-live-queue"
      aria-busy={refreshing}
      className="self-start overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(15,23,42,0.04)] lg:sticky lg:top-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/80 px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-foreground">Doctor queue</h2>
          <p className="mt-1 text-sm text-muted-foreground">Priority first, then arrival time.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {live ? (
            <span
              data-testid="doctor-live-status"
              className="inline-flex items-center gap-1.5 rounded-md bg-[var(--status-normal-background)] px-2 py-1 text-[11px] font-medium text-[var(--status-normal-foreground)]"
            >
              <span className="size-1.5 rounded-full bg-[var(--status-normal)]" aria-hidden="true" />
              Live
            </span>
          ) : (
            <button
              type="button"
              data-testid="doctor-reconnect"
              onClick={onReconnect}
              className="inline-flex items-center gap-1.5 rounded-md bg-[var(--status-warning-background)] px-2 py-1 text-[11px] font-medium text-[var(--status-warning-foreground)] outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <AlertCircle className="size-3" aria-hidden="true" />
              Updates paused. Reconnect
            </button>
          )}
          <Badge variant="secondary" className="font-mono text-[10px]">
            {filtered.length}/{entries.length}
          </Badge>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onRefresh}
            aria-label="Refresh doctor queue"
            disabled={refreshing}
            className={refreshing ? "opacity-60" : undefined}
          >
            <RefreshCw aria-hidden="true" className="size-4" />
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-3 border-b border-border/70 bg-muted/20 px-5 py-4 lg:flex-row lg:items-end">
        <label className="min-w-0 flex-1">
          <span className="mb-1.5 block font-mono text-[10px] tracking-[0.14em] text-muted-foreground uppercase">
            Patient
          </span>
          <span className="relative block">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              className="h-9 pr-9 pl-9 text-sm"
              placeholder="Name, MRN or encounter"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Search doctor queue"
              maxLength={100}
              autoComplete="off"
            />
            {query ? (
              <button
                type="button"
                className="absolute top-1/2 right-2 grid size-6 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => setQuery("")}
                aria-label="Clear queue search"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            ) : null}
          </span>
        </label>
        <label className="w-full lg:w-40">
          <span className="mb-1.5 block font-mono text-[10px] tracking-[0.14em] text-muted-foreground uppercase">
            Priority
          </span>
          <select
            className={SELECT_CLASS}
            value={priorityFilter}
            onChange={(event) => setPriorityFilter(event.target.value as PriorityFilter)}
            aria-label="Filter doctor queue by priority"
          >
            <option value="all">All priorities</option>
            {Object.entries(PRIORITY_META).map(([value, meta]) => (
              <option key={value} value={value}>
                {meta.label}
              </option>
            ))}
          </select>
        </label>
        <label className="w-full lg:w-36">
          <span className="mb-1.5 block font-mono text-[10px] tracking-[0.14em] text-muted-foreground uppercase">
            Stage
          </span>
          <select
            className={SELECT_CLASS}
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
            aria-label="Filter doctor queue by stage"
          >
            <option value="all">All stages</option>
            {(["waiting", "called", "in_service"] as const).map((status) => (
              <option key={status} value={status}>
                {DOCTOR_STATUS_META[status].label}
              </option>
            ))}
          </select>
        </label>
        {hasFilters ? (
          <Button type="button" variant="ghost" size="sm" onClick={clearFilters} className="shrink-0">
            Clear filters
          </Button>
        ) : null}
      </div>

      {error ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--status-critical)]/20 bg-[var(--status-critical-background)]/35 px-5 py-3"
        >
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <AlertCircle className="size-4 text-[var(--status-critical)]" aria-hidden="true" />
            Queue refresh failed: {error}. Showing the last received list.
          </p>
          <Button variant="outline" size="sm" onClick={onRefresh}>
            Try again
          </Button>
        </div>
      ) : null}

      {loading ? (
        <div className="space-y-4 px-5 py-5" aria-label="Loading doctor queue">
          {[0, 1, 2].map((index) => (
            <div key={index} className="flex items-center gap-3">
              <Skeleton className="size-9 shrink-0 rounded-full" />
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-3 w-2/3" />
                <Skeleton className="h-2.5 w-1/3" />
              </div>
              <Skeleton className="h-5 w-16" />
            </div>
          ))}
        </div>
      ) : entries.length === 0 ? (
        <div className="p-5">
          <EmptyState
            data-testid="doctor-queue-empty"
            icon={Stethoscope}
            headingLevel={3}
            title="No patients waiting for a doctor"
            description="Patients routed from triage appear here as soon as they are ready."
          />
        </div>
      ) : filtered.length === 0 ? (
        <div className="p-5">
          <EmptyState
            icon={Search}
            headingLevel={3}
            title="No patients match these filters"
            description="Clear the search or filters to see the full doctor queue."
            action={
              <Button variant="outline" size="sm" onClick={clearFilters}>
                Clear filters
              </Button>
            }
          />
        </div>
      ) : (
        <ul className="divide-y divide-border">
          {filtered.map((entry) => {
            const active = selectedId === entry.id;
            return (
              <li key={entry.id} data-testid={`queue-row-${entry.id}`}>
                <button
                  type="button"
                  onClick={() => onSelect(entry)}
                  aria-current={active ? "true" : undefined}
                  className={cn(
                    "flex w-full items-center gap-3 border-l-4 px-4 py-3 text-left transition-colors hover:bg-secondary focus-visible:bg-secondary focus-visible:outline-none",
                    PRIORITY_META[entry.priority].bar,
                    active && "bg-[var(--status-normal-background)]/40",
                  )}
                >
                  <span className="grid size-9 shrink-0 place-items-center rounded-full bg-secondary text-[11px] font-semibold text-primary">
                    {initials(entry)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium">
                        {entry.firstName} {entry.lastName}
                      </span>
                      <Badge
                        variant="outline"
                        className={cn("px-1.5 py-0 text-[9px]", DOCTOR_STATUS_META[entry.status].badge)}
                      >
                        {DOCTOR_STATUS_META[entry.status].label}
                      </Badge>
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground">
                      {entry.mrn} · {entry.encounterNo}
                    </span>
                    {entry.roomName ? (
                      <span className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground">
                        <MapPin className="size-3" aria-hidden="true" />
                        {entry.roomName}
                      </span>
                    ) : null}
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <Badge variant="outline" className={PRIORITY_META[entry.priority].badge}>
                      {PRIORITY_META[entry.priority].label}
                    </Badge>
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {waitTime(entry.queuedAt, now)}
                    </span>
                    {entry.allergies.length > 0 ? (
                      <span className="text-[10px] font-medium text-[var(--status-critical-foreground)] dark:text-[var(--status-critical)]">
                        Allergy
                      </span>
                    ) : null}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="border-t border-border/70 px-5 py-2.5 text-[11px] text-muted-foreground">
        Waiting time updates every second. Live updates are {live ? "on" : "paused"}.
      </div>
    </section>
  );
}
