"use client";

import { CalendarClock, Loader2, Search, UserRound, X } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import {
  ageFromDob,
  DEPARTMENT_OPTIONS,
  formatDateTime,
  fromDateTimeLocal,
  fullName,
  initials,
  postAppointmentCommand,
  searchPatients,
  toDateTimeLocal,
  todayIso,
  type AppointmentRow,
  type PatientOption,
  type RecallRow,
} from "@/components/reception/appointments-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const SEARCH_DEBOUNCE_MS = 280;
const MIN_QUERY_LENGTH = 2;

function nextSlot(): string {
  const value = new Date();
  value.setMinutes(value.getMinutes() + (30 - (value.getMinutes() % 30)), 0, 0);
  return toDateTimeLocal(value.toISOString());
}

function slotForDate(date: string): string {
  if (date === todayIso()) return nextSlot();
  return `${date}T09:00`;
}

function DialogShell({
  open,
  onClose,
  eyebrow,
  title,
  description,
  children,
  wide = false,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  eyebrow: string;
  title: string;
  description: string;
  children: ReactNode;
  wide?: boolean;
  testId?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      data-testid={testId}
      className={cn(
        "m-auto w-[calc(100%-2rem)] overflow-hidden rounded-xl border border-border bg-card p-0 text-foreground shadow-xl backdrop:bg-black/50",
        wide ? "max-w-2xl" : "max-w-lg",
      )}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
    >
      <div className="flex items-start justify-between gap-4 border-b border-border/80 px-5 py-4">
        <div className="min-w-0">
          <p className="font-mono text-[10px] tracking-[0.16em] text-muted-foreground uppercase">
            {eyebrow}
          </p>
          <h2 id={titleId} className="mt-1 text-base font-semibold text-foreground">
            {title}
          </h2>
          <p id={descriptionId} className="mt-1 text-sm leading-6 text-muted-foreground">
            {description}
          </p>
        </div>
        <Button type="button" variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close">
          <X aria-hidden="true" />
        </Button>
      </div>
      <div className="max-h-[72vh] overflow-y-auto p-5">{children}</div>
    </dialog>
  );
}

function ErrorNote({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="rounded-md border border-[var(--status-critical)]/30 bg-[var(--status-critical-background)] px-3 py-2 text-sm text-[var(--status-critical-foreground)]"
    >
      {message}
    </p>
  );
}

export function PatientPicker({
  selected,
  onSelect,
  disabled = false,
  autoFocus = false,
}: {
  selected: PatientOption | null;
  onSelect: (patient: PatientOption | null) => void;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<PatientOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const query = term.trim();
    if (query.length < MIN_QUERY_LENGTH) {
      setResults([]);
      setError(null);
      setLoading(false);
      return;
    }

    let active = true;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const found = await searchPatients(query);
        if (!active) return;
        setResults(found);
        setError(null);
      } catch (searchError) {
        if (!active) return;
        setError(searchError instanceof Error ? searchError.message : "Could not search patients");
      } finally {
        if (active) setLoading(false);
      }
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [term]);

  if (selected) {
    const age = ageFromDob(selected.dob);
    return (
      <div className="flex items-center gap-3 rounded-lg border border-border bg-secondary/60 px-3 py-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-card text-xs font-semibold text-primary">
          {initials(selected)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">{fullName(selected)}</p>
          <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
            <span className="font-mono">{selected.mrn}</span>
            {selected.sex ? <span>{selected.sex}</span> : null}
            {age ? <span>{age}</span> : null}
            {selected.phone ? <span>{selected.phone}</span> : null}
          </p>
        </div>
        {!disabled ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => onSelect(null)}>
            Change
          </Button>
        ) : null}
      </div>
    );
  }

  const query = term.trim();

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          className="h-10 pr-9 pl-9"
          placeholder="Name, MRN, phone or national ID"
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          autoComplete="off"
          autoFocus={autoFocus}
          aria-label="Search patients"
        />
        {loading ? (
          <Loader2
            className="absolute top-1/2 right-3 size-4 -translate-y-1/2 animate-spin text-muted-foreground"
            aria-hidden="true"
          />
        ) : null}
      </div>

      {query.length < MIN_QUERY_LENGTH ? (
        <p className="text-xs text-muted-foreground">
          Type at least {MIN_QUERY_LENGTH} characters to search the registry.
        </p>
      ) : error ? (
        <ErrorNote message={error} />
      ) : loading && results.length === 0 ? (
        <div className="space-y-2">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : results.length === 0 ? (
        <p className="rounded-md border border-dashed border-border px-3 py-3 text-sm text-muted-foreground">
          No patient matches “{query}”. Register them at the front desk first.
        </p>
      ) : (
        <ul className="max-h-56 divide-y divide-border/70 overflow-y-auto rounded-lg border border-border bg-background">
          {results.map((patient) => (
            <li key={patient.id}>
              <button
                type="button"
                onClick={() => {
                  onSelect(patient);
                  setTerm("");
                  setResults([]);
                }}
                className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary text-[10px] font-semibold text-primary">
                  {initials(patient)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{fullName(patient)}</span>
                  <span className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                    <span className="font-mono">{patient.mrn}</span>
                    {patient.sex ? <span>{patient.sex}</span> : null}
                    {patient.phone ? <span>{patient.phone}</span> : null}
                  </span>
                </span>
                <UserRound className="size-4 text-muted-foreground" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface BookingDialogProps {
  open: boolean;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  branchId: string;
  defaultDate: string;
  /** Reschedule an existing booking when set. */
  appointment?: AppointmentRow | null;
  /** Book a recall instead of a fresh appointment when set. */
  recall?: RecallRow | null;
}

export function BookingDialog({
  open,
  onClose,
  onSaved,
  branchId,
  defaultDate,
  appointment = null,
  recall = null,
}: BookingDialogProps) {
  const [patient, setPatient] = useState<PatientOption | null>(null);
  // Filled when the dialog opens so SSR and hydration see the same value.
  const [slot, setSlot] = useState("");
  const [duration, setDuration] = useState("20");
  const [department, setDepartment] = useState("Triage");
  const [source, setSource] = useState("phone");
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPatient(null);
    setSlot(slotForDate(defaultDate));
    setDuration(appointment ? String(appointment.durationMinutes) : "20");
    setDepartment(recall?.department ?? appointment?.department ?? "Triage");
    setSource("phone");
    setReason(recall?.reason ?? appointment?.reason ?? "");
    setNotes("");
    setError(null);
  }, [open, defaultDate, appointment, recall]);

  const mode = recall ? "recall" : appointment ? "reschedule" : "book";

  const title =
    mode === "recall"
      ? "Book this recall"
      : mode === "reschedule"
        ? "Move appointment"
        : "Book an appointment";
  const description =
    mode === "recall"
      ? "Give the patient a slot. The recall is linked to the booking, so the reason stays visible."
      : mode === "reschedule"
        ? "Pick a new date and time. The change is audited and keeps the same appointment number."
        : "Reserve a slot for a registered patient. Checking in later opens the normal encounter.";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setError(null);

    if (mode !== "reschedule" && !patient) {
      setError("Select the patient first.");
      return;
    }
    if (!slot) {
      setError("Choose a date and time.");
      return;
    }
    if (mode === "recall" && reason.trim().length < 3) {
      setError("Describe why the patient is being recalled.");
      return;
    }

    setSaving(true);
    try {
      if (mode === "recall" && recall) {
        await postAppointmentCommand("/api/appointments/recalls", "bookRecall", {
          recallId: recall.id,
          scheduledFor: fromDateTimeLocal(slot),
          durationMinutes: Number(duration),
        });
      } else if (mode === "reschedule" && appointment) {
        await postAppointmentCommand("/api/appointments", "rescheduleAppointment", {
          appointmentId: appointment.id,
          scheduledFor: fromDateTimeLocal(slot),
          durationMinutes: Number(duration),
          reason: reason.trim() || undefined,
        });
      } else if (patient) {
        await postAppointmentCommand("/api/appointments", "scheduleAppointment", {
          patientId: patient.id,
          branchId,
          scheduledFor: fromDateTimeLocal(slot),
          durationMinutes: Number(duration),
          department,
          source,
          reason: reason.trim() || undefined,
          notes: notes.trim() || undefined,
        });
      }
      await onSaved();
      onClose();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Could not save the booking");
    } finally {
      setSaving(false);
    }
  }

  return (
    <DialogShell
      open={open}
      onClose={onClose}
      eyebrow={mode === "recall" ? "Recall" : "Front desk"}
      title={title}
      description={description}
      wide
      testId="booking-dialog"
    >
      <form className="space-y-4" onSubmit={submit}>
        {mode === "book" ? (
          <div className="space-y-1.5">
            <Label htmlFor="booking-patient">Patient</Label>
            <PatientPicker selected={patient} onSelect={setPatient} autoFocus />
          </div>
        ) : (
          <div className="rounded-lg border border-border bg-secondary/50 px-3 py-3">
            <p className="text-[11px] font-medium tracking-[0.12em] text-muted-foreground uppercase">
              {mode === "recall" ? "Recalled patient" : "Existing booking"}
            </p>
            {appointment ? (
              <>
                <p className="mt-1 text-sm font-medium">
                  {fullName(appointment)} · <span className="font-mono">{appointment.mrn}</span>
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {appointment.appointmentNo} · currently {formatDateTime(appointment.scheduledFor, appointment.timezone)}
                </p>
              </>
            ) : recall ? (
              <>
                <p className="mt-1 text-sm font-medium">
                  {fullName(recall)} · <span className="font-mono">{recall.mrn}</span>
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Due {recall.dueOn} · {recall.reason}
                </p>
              </>
            ) : null}
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="booking-slot">Date and time</Label>
            <Input
              id="booking-slot"
              type="datetime-local"
              value={slot}
              onChange={(event) => setSlot(event.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="booking-duration">Duration (minutes)</Label>
            <Input
              id="booking-duration"
              type="number"
              min={5}
              max={240}
              step={5}
              value={duration}
              onChange={(event) => setDuration(event.target.value)}
              required
            />
          </div>
        </div>

        {mode === "book" ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="booking-department">Department</Label>
              <select
                id="booking-department"
                className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                value={department}
                onChange={(event) => setDepartment(event.target.value)}
              >
                {DEPARTMENT_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="booking-source">Booked by</Label>
              <select
                id="booking-source"
                className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                value={source}
                onChange={(event) => setSource(event.target.value)}
              >
                <option value="phone">Phone</option>
                <option value="walk_in">Walk-in</option>
                <option value="online">Online</option>
                <option value="referral">Referral</option>
              </select>
            </div>
          </div>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="booking-reason">
            Reason {mode === "reschedule" ? "(optional)" : ""}
          </Label>
          <Input
            id="booking-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Follow-up, immunisation, review results…"
            maxLength={500}
          />
        </div>

        {mode === "book" ? (
          <div className="space-y-1.5">
            <Label htmlFor="booking-notes">Notes (optional)</Label>
            <textarea
              id="booking-notes"
              className="min-h-20 w-full rounded-lg border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              maxLength={2000}
              placeholder="Anything the clinician should know before the visit."
            />
          </div>
        ) : null}

        {error ? <ErrorNote message={error} /> : null}

        <div className="flex items-center justify-end gap-2 border-t border-border/70 pt-4">
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? <Loader2 className="animate-spin" aria-hidden="true" /> : <CalendarClock aria-hidden="true" />}
            {saving
              ? "Saving…"
              : mode === "recall"
                ? "Book recall"
                : mode === "reschedule"
                  ? "Move appointment"
                  : "Book appointment"}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}

export function ReasonDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel,
  busy = false,
  tone = "destructive",
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<boolean>;
  title: string;
  description: string;
  confirmLabel: string;
  busy?: boolean;
  tone?: "default" | "destructive";
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setReason("");
      setError(null);
    }
  }, [open]);

  const pending = busy || saving;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (reason.trim().length < 3) {
      setError("Give a short reason (at least 3 characters).");
      return;
    }
    setSaving(true);
    const ok = await onConfirm(reason.trim());
    setSaving(false);
    if (ok) onClose();
  }

  return (
    <DialogShell
      open={open}
      onClose={onClose}
      eyebrow="Audit trail"
      title={title}
      description={description}
      testId="reason-dialog"
    >
      <form className="space-y-4" onSubmit={submit}>
        <div className="space-y-1.5">
          <Label htmlFor="reason-input">Reason</Label>
          <Input
            id="reason-input"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Patient called to cancel, went to another facility…"
            maxLength={500}
            autoFocus
          />
        </div>
        {error ? <ErrorNote message={error} /> : null}
        <div className="flex items-center justify-end gap-2 border-t border-border/70 pt-4">
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            Keep as is
          </Button>
          <Button type="submit" variant={tone === "destructive" ? "destructive" : "default"} disabled={pending}>
            {pending ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
            {pending ? "Saving…" : confirmLabel}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}

export function NewRecallDialog({
  open,
  onClose,
  onSaved,
  branchId,
  defaultDate,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  branchId: string;
  defaultDate: string;
}) {
  const [patient, setPatient] = useState<PatientOption | null>(null);
  const [dueOn, setDueOn] = useState(defaultDate);
  const [reason, setReason] = useState("");
  const [department, setDepartment] = useState("Triage");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPatient(null);
    setDueOn(defaultDate);
    setReason("");
    setDepartment("Triage");
    setNotes("");
    setError(null);
  }, [open, defaultDate]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setError(null);
    if (!patient) {
      setError("Select the patient first.");
      return;
    }
    if (reason.trim().length < 3) {
      setError("Describe why the patient should come back.");
      return;
    }
    setSaving(true);
    try {
      await postAppointmentCommand("/api/appointments/recalls", "createRecall", {
        patientId: patient.id,
        branchId,
        dueOn,
        reason: reason.trim(),
        department,
        notes: notes.trim() || undefined,
      });
      await onSaved();
      onClose();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Could not save the recall");
    } finally {
      setSaving(false);
    }
  }

  return (
    <DialogShell
      open={open}
      onClose={onClose}
      eyebrow="Recall"
      title="Add a patient recall"
      description="Record why and when the patient should return. The front desk works this list daily."
      testId="recall-dialog"
    >
      <form className="space-y-4" onSubmit={submit}>
        <div className="space-y-1.5">
          <Label htmlFor="recall-patient">Patient</Label>
          <PatientPicker selected={patient} onSelect={setPatient} autoFocus />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="recall-due">Due on</Label>
            <Input
              id="recall-due"
              type="date"
              value={dueOn}
              onChange={(event) => setDueOn(event.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="recall-department">Department</Label>
            <select
              id="recall-department"
              className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              value={department}
              onChange={(event) => setDepartment(event.target.value)}
            >
              {DEPARTMENT_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="recall-reason">Reason</Label>
          <Input
            id="recall-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Second vaccine dose, ANC review, repeat blood pressure…"
            maxLength={500}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="recall-notes">Notes (optional)</Label>
          <textarea
            id="recall-notes"
            className="min-h-20 w-full rounded-lg border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            maxLength={2000}
            placeholder="Best time to call, preferred language, transport notes."
          />
        </div>
        {error ? <ErrorNote message={error} /> : null}
        <div className="flex items-center justify-end gap-2 border-t border-border/70 pt-4">
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
            {saving ? "Saving…" : "Add recall"}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
