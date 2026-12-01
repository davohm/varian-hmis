"use client";

import { useState } from "react";
import { toast } from "sonner";

import {
  AppointmentCommandError,
  postAppointmentCommand,
} from "@/components/reception/appointments-types";

/**
 * Shared mutation runner: one in-flight command at a time, a toast on success
 * and the exact validation message from the command schema on failure.
 */
export function useAppointmentCommand(path: string, refresh: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run<T>(
    command: string,
    input: Record<string, unknown>,
    successMessage: string,
  ): Promise<T | null> {
    setBusy(true);
    setError(null);
    try {
      const result = await postAppointmentCommand<T>(path, command, input);
      toast.success(successMessage);
      await refresh();
      return result;
    } catch (commandError) {
      const message =
        commandError instanceof AppointmentCommandError || commandError instanceof Error
          ? commandError.message
          : "The command could not be completed";
      setError(message);
      toast.error(message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  return { busy, error, run, clearError: () => setError(null) };
}
