import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";

import { APPOINTMENT_WRITE_ROLES } from "@/lib/navigation";
import { apiErrorResponse } from "@/server/auth/api-error";
import { actorFromRequest, requireApiFacility } from "@/server/auth/api-context";
import { ForbiddenError, UnauthorizedError } from "@/server/auth/guards";

type AppointmentCommand = (input: Record<string, unknown>) => Promise<unknown>;

const commandRequestSchema = z.object({
  command: z.string().trim().min(1).max(64),
  input: z.record(z.string(), z.unknown()).default({}),
});

/**
 * Scheduling mutations share one guarded endpoint. Each command still owns its
 * schema, idempotency key and facility scope; this layer only authenticates the
 * caller, pins the active facility and normalises error responses.
 */
export async function handleAppointmentCommand(
  request: NextRequest,
  commands: Record<string, AppointmentCommand>,
): Promise<NextResponse> {
  try {
    const { facilityId, staff } = await requireApiFacility(APPOINTMENT_WRITE_ROLES);

    const body = commandRequestSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) {
      return NextResponse.json(
        { error: "Invalid appointment command", issues: body.error.issues },
        { status: 400 },
      );
    }

    const run = commands[body.data.command];
    if (!run) {
      return NextResponse.json({ error: "Unknown command" }, { status: 400 });
    }

    const { facilityId: _facility, actor: _actor, ...cleanInput } = body.data.input;
    void _facility;
    void _actor;

    const result = await run({
      ...cleanInput,
      facilityId,
      actor: actorFromRequest(request, staff.user.id),
    });
    return NextResponse.json({ result }, { status: 201 });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: "Invalid appointment command", issues: error.issues },
        { status: 400 },
      );
    }
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
      return apiErrorResponse(error);
    }
    if (error instanceof Error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return apiErrorResponse(error);
  }
}
